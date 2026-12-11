/**
 * Automated Regression Tests for Transaction, Investment & Ledger Idempotency
 *
 * Target DB: mongodb://127.0.0.1:27017/tapit_test_db (disposable local DB)
 */

const http = require('http');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { app } = require('./src/server');
const Transaction = require('./src/models/Transaction');
const Category = require('./src/models/Category');
const Item = require('./src/models/Item');
const Investment = require('./src/models/Investment');
const InvestmentTransaction = require('./src/models/InvestmentTransaction');
const LedgerTransaction = require('./src/models/LedgerTransaction');

const TEST_DB_URI = process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017/tapit_test_db';
const TEST_PORT = 5098;

let server;
let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    console.log(`  [PASS] ${label}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${label}`);
    failed++;
  }
}

function req(method, path, data, token, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const headers = {
      'Content-Type': 'application/json',
      ...extraHeaders,
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const request = http.request(
      {
        hostname: '127.0.0.1',
        port: TEST_PORT,
        path,
        method,
        headers,
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          let parsed;
          try {
            parsed = JSON.parse(body);
          } catch {
            parsed = body;
          }
          resolve({ statusCode: res.statusCode, data: parsed });
        });
      }
    );

    request.on('error', reject);
    if (data !== undefined && data !== null) {
      request.write(typeof data === 'string' ? data : JSON.stringify(data));
    }
    request.end();
  });
}

async function runTests() {
  try {
    console.log('Connecting to disposable test DB:', TEST_DB_URI);
    await mongoose.connect(TEST_DB_URI);
    await mongoose.connection.db.dropDatabase();

    server = await new Promise((resolve) => {
      const s = app.listen(TEST_PORT, () => resolve(s));
    });

    // Register Alice and Bob
    const aliceReg = await req('POST', '/api/auth/register', {
      name: 'Alice',
      email: 'alice_idem@test.com',
      password: 'Password123!',
      phone: '9990001111',
    });
    assert(aliceReg.statusCode === 201 && aliceReg.data.token, 'Alice registered');
    const aliceToken = aliceReg.data.token;
    const aliceId = aliceReg.data.user.id;

    const bobReg = await req('POST', '/api/auth/register', {
      name: 'Bob',
      email: 'bob_idem@test.com',
      password: 'Password123!',
      phone: '9990002222',
    });
    assert(bobReg.statusCode === 201 && bobReg.data.token, 'Bob registered');
    const bobToken = bobReg.data.token;

    // Create Category and Item for Alice
    const catRes = await req('POST', '/api/categories', { name: 'Food', type: 'expense', icon: 'food' }, aliceToken);
    assert(catRes.statusCode === 201, 'Category created');
    const categoryId = catRes.data.id;

    const itemRes = await req(
      'POST',
      '/api/items',
      { title: 'Coffee', categoryId, amount: 150, isExpense: true },
      aliceToken
    );
    assert(itemRes.statusCode === 201, 'Item created');
    const itemId = itemRes.data.id;

    console.log('\n--- 1. Client `id` Acceptance & Repeated Submission Idempotency ---');
    const txId1 = crypto.randomBytes(10).toString('hex');
    const txPayload = {
      id: txId1,
      title: 'Coffee',
      amount: 150,
      isExpense: true,
      dateTime: '2026-01-15T10:00:00.000Z',
      categoryId,
      itemId,
      paymentMethod: 'UPI',
    };

    const create1 = await req('POST', '/api/transactions', txPayload, aliceToken);
    assert(create1.statusCode === 201, 'Initial transaction creation returns 201');
    assert(create1.data.id === txId1 && create1.data.$id === txId1, 'Server persisted client-supplied `id`');

    const retry1 = await req('POST', '/api/transactions', txPayload, aliceToken);
    assert(retry1.statusCode === 200, 'Repeated transaction submission returns 200');
    assert(retry1.data.id === txId1, 'Replay returns the exact same transaction ID');

    const txCount1 = await Transaction.countDocuments({ userId: aliceId });
    assert(txCount1 === 1, 'No duplicate transaction created on sequential retry');

    let catDoc = await Category.findById(categoryId);
    let itemDoc = await Item.findById(itemId);
    assert(catDoc.usageCount === 1, 'Category usageCount incremented exactly once after sequential retry');
    assert(itemDoc.usageCount === 1, 'Item usageCount incremented exactly once after sequential retry');

    console.log('\n--- 2. Concurrent Submissions of Same Transaction ---');
    const txIdConcurrent = crypto.randomBytes(10).toString('hex');
    const concurrentPayload = {
      id: txIdConcurrent,
      title: 'Coffee',
      amount: 150,
      isExpense: true,
      dateTime: '2026-01-15T10:05:00.000Z',
      categoryId,
      itemId,
    };

    const concurrentResponses = await Promise.all(
      Array.from({ length: 5 }, () => req('POST', '/api/transactions', concurrentPayload, aliceToken))
    );
    const createdStatuses = concurrentResponses.filter((r) => r.statusCode === 201).length;
    const replayStatuses = concurrentResponses.filter((r) => r.statusCode === 200).length;
    assert(createdStatuses === 1 && replayStatuses === 4, 'Concurrent burst: 1 created (201) and 4 replayed (200)');
    assert(
      concurrentResponses.every((r) => r.data.id === txIdConcurrent),
      'All concurrent responses return the same transaction ID'
    );

    const txCount2 = await Transaction.countDocuments({ userId: aliceId, _id: txIdConcurrent });
    assert(txCount2 === 1, 'Concurrent submissions created exactly 1 database record');

    catDoc = await Category.findById(categoryId);
    itemDoc = await Item.findById(itemId);
    assert(catDoc.usageCount === 2, 'Category usageCount incremented once for concurrent burst (now 2)');
    assert(itemDoc.usageCount === 2, 'Item usageCount incremented once for concurrent burst (now 2)');

    console.log('\n--- 3. Two Legitimate Transactions with Identical Title, Amount, and Date ---');
    const legitIdA = crypto.randomBytes(10).toString('hex');
    const legitIdB = crypto.randomBytes(10).toString('hex');
    const sameTime = '2026-01-15T11:00:00.000Z';

    const legitA = await req(
      'POST',
      '/api/transactions',
      { id: legitIdA, title: 'Coffee', amount: 150, isExpense: true, dateTime: sameTime, categoryId, itemId },
      aliceToken
    );
    const legitB = await req(
      'POST',
      '/api/transactions',
      { id: legitIdB, title: 'Coffee', amount: 150, isExpense: true, dateTime: sameTime, categoryId, itemId },
      aliceToken
    );
    assert(legitA.statusCode === 201 && legitB.statusCode === 201, 'Both legitimate identical transactions created');
    assert(legitA.data.id !== legitB.data.id, 'Legitimate transactions have distinct IDs');

    const totalAliceTx = await Transaction.countDocuments({ userId: aliceId });
    assert(totalAliceTx === 4, 'All 4 distinct Alice transactions exist in DB');

    catDoc = await Category.findById(categoryId);
    itemDoc = await Item.findById(itemId);
    assert(catDoc.usageCount === 4 && itemDoc.usageCount === 4, 'Usage counts accurately equal 4');

    console.log('\n--- 4. Cross-Account Identifier Conflict ---');
    const bobConflict = await req(
      'POST',
      '/api/transactions',
      { id: txId1, title: 'Hijack', amount: 9999, isExpense: true },
      bobToken
    );
    assert(bobConflict.statusCode === 409, 'Cross-account transaction ID conflict returns 409');
    assert(!bobConflict.data.title, 'Cross-account conflict does not leak Alice transaction data');

    const aliceOriginal = await Transaction.findById(txId1);
    assert(aliceOriginal.title === 'Coffee' && aliceOriginal.amount === 150, 'Alice transaction untouched after conflict');

    console.log('\n--- 5. Historical Migrated Record Compatibility ---');
    const legacyId = crypto.randomBytes(10).toString('hex');
    await Transaction.create({
      _id: legacyId,
      userId: aliceId,
      title: 'Migrated Legacy Tx',
      amount: 500,
      isExpense: true,
      dateTime: new Date('2024-01-01T00:00:00.000Z'),
    });
    const listAfterLegacy = await req('GET', '/api/transactions', null, aliceToken);
    assert(
      listAfterLegacy.statusCode === 200 && listAfterLegacy.data.some((t) => t.id === legacyId),
      'Migrated historical transaction remains readable'
    );

    console.log('\n--- 6. Investment & InvestmentTransaction Idempotency ---');
    const invId = crypto.randomBytes(10).toString('hex');
    const invPayload = { id: invId, name: 'NIFTY50', type: 'ETF', investedAmount: 1000, currentAmount: 1000, quantity: 10 };
    const invRes1 = await req('POST', '/api/investments', invPayload, aliceToken);
    const invRes2 = await req('POST', '/api/investments', invPayload, aliceToken);
    const invConflict = await req('POST', '/api/investments', invPayload, bobToken);
    assert(invRes1.statusCode === 201 && invRes2.statusCode === 200, 'Investment creation is idempotent');
    assert(invConflict.statusCode === 409, 'Cross-account investment ID conflict returns 409');

    const invTxId = crypto.randomBytes(10).toString('hex');
    const invTxPayload = { id: invTxId, investmentId: invId, type: 'buy', amount: 1000, quantity: 10, pricePerUnit: 100 };
    const invTxBurst = await Promise.all([
      req('POST', '/api/investments/transactions', invTxPayload, aliceToken),
      req('POST', '/api/investments/transactions', invTxPayload, aliceToken),
      req('POST', '/api/investments/transactions', invTxPayload, aliceToken),
    ]);
    assert(
      invTxBurst.filter((r) => r.statusCode === 201).length === 1 &&
        invTxBurst.filter((r) => r.statusCode === 200).length === 2,
      'Concurrent investment transaction submissions produce 1 created + 2 replays'
    );
    const invTxConflict = await req('POST', '/api/investments/transactions', invTxPayload, bobToken);
    assert(invTxConflict.statusCode === 409, 'Cross-account investment transaction ID conflict returns 409');

    console.log('\n--- 7. Ledger Transaction Idempotency ---');
    const ledgerId = crypto.randomBytes(10).toString('hex');
    const ledgerPayload = {
      id: ledgerId,
      senderId: aliceId,
      senderName: 'Alice',
      receiverName: 'Friend',
      amount: 250,
      description: 'Lunch',
      status: 'confirmed',
    };
    const ledgerBurst = await Promise.all([
      req('POST', '/api/ledger', ledgerPayload, aliceToken),
      req('POST', '/api/ledger', ledgerPayload, aliceToken),
    ]);
    assert(
      ledgerBurst.filter((r) => r.statusCode === 201).length === 1 &&
        ledgerBurst.filter((r) => r.statusCode === 200).length === 1,
      'Concurrent ledger submissions produce 1 created + 1 replay'
    );
    const ledgerConflict = await req('POST', '/api/ledger', ledgerPayload, bobToken);
    assert(ledgerConflict.statusCode === 409, 'Cross-account ledger ID conflict returns 409');
  } catch (err) {
    console.error('Unexpected error:', err);
    failed++;
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.db.dropDatabase();
      await mongoose.disconnect();
    }
    console.log(`\nIdempotency Suite Summary: ${passed} Passed, ${failed} Failed`);
    process.exit(failed > 0 ? 1 : 0);
  }
}

runTests();
