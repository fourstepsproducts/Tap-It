/**
 * Comprehensive Automated Test Suite for Tap-It MongoDB Backend
 * 
 * Verifies:
 * 1. Health check endpoint
 * 2. Auth: Register new user (with Argon2 password hashing)
 * 3. Auth: Login with created user & verify JWT issuance
 * 4. Auth: Get current user profile (/api/auth/me)
 * 5. Auth: Login failure on incorrect password
 * 6. Profile CRUD & Search & Batch lookup (/api/profiles)
 * 7. Category CRUD & Increment usage (/api/categories)
 * 8. Item CRUD & Increment usage (/api/items)
 * 9. Transaction CRUD & month/year query & reset (/api/transactions)
 * 10. Ledger Transaction CRUD & status toggle & person aggregation & reset (/api/ledger)
 * 11. Investment CRUD & user-scoped reset (/api/investments)
 * 12. Notification CRUD & read/read-all status (/api/notifications)
 * 13. Dutch Group CRUD, inviteCode join, Expense & Settlement CRUD, status updates, reset (/api/dutch)
 * 14. Goal CRUD (/api/goals)
 * 15. User Data Isolation: Ensure User B cannot see/modify User A's private data
 * 16. Appwrite Password Envelope Verification:
 *     - Synthetic fixture with 12-byte hex IV, 16-byte hex tag, base64 data
 *     - Decryption with APPWRITE_OPENSSL_KEY
 *     - Correct password match
 *     - Wrong password rejection
 *     - Transparent login password upgrade in database
 * 17. Profile Photo Multipart Upload, User+Profile synchronization, and Replacement
 * 
 * Target DB: mongodb://127.0.0.1:27017/tapit_test_db
 */

const http = require('http');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { app } = require('./src/server');
const { verifyPassword, hashPassword, decryptAppwritePassword } = require('./src/utils/password');
const User = require('./src/models/User');
const Profile = require('./src/models/Profile');

const TEST_DB_URI = process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017/tapit_test_db';
const TEST_PORT = 5099;
const TEST_APPWRITE_KEY = 'tapit_test_appwrite_openssl_key_32b!'; // 32+ bytes key

// Set APPWRITE_OPENSSL_KEY in test environment
process.env.APPWRITE_OPENSSL_KEY = TEST_APPWRITE_KEY;

let server;

function makeRequest(options, postData) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        let parsed;
        try {
          parsed = JSON.parse(body);
        } catch {
          parsed = body;
        }
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          data: parsed
        });
      });
    });

    req.on('error', (err) => reject(err));

    if (postData) {
      if (Buffer.isBuffer(postData)) {
        req.write(postData);
      } else {
        req.write(typeof postData === 'string' ? postData : JSON.stringify(postData));
      }
    }
    req.end();
  });
}

function req(method, path, data, token, extraHeaders = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...extraHeaders
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  return makeRequest(
    {
      hostname: '127.0.0.1',
      port: TEST_PORT,
      path,
      method,
      headers
    },
    data
  );
}

// Helper to make multipart/form-data upload request
function uploadMultipart(path, fieldName, filename, fileBuffer, mimeType, token) {
  const boundary = '----WebKitFormBoundary' + crypto.randomBytes(16).toString('hex');
  const header = `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\nContent-Type: ${mimeType}\r\n\r\n`;
  const footer = `\r\n--${boundary}--\r\n`;

  const payload = Buffer.concat([
    Buffer.from(header, 'utf8'),
    fileBuffer,
    Buffer.from(footer, 'utf8')
  ]);

  const headers = {
    'Content-Type': `multipart/form-data; boundary=${boundary}`,
    'Content-Length': payload.length
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  return makeRequest(
    {
      hostname: '127.0.0.1',
      port: TEST_PORT,
      path,
      method: 'POST',
      headers
    },
    payload
  );
}

// Synthesizes an exact Appwrite-compatible AES-128-GCM encrypted envelope
function createLegacyAppwriteEnvelope(plaintextArgonHash, keyString) {
  let keyBuf = Buffer.from(keyString, 'utf-8').subarray(0, 16);
  const ivBuf = crypto.randomBytes(12); // 12 bytes = 24 hex chars
  const cipher = crypto.createCipheriv('aes-128-gcm', keyBuf, ivBuf);
  
  let enc = cipher.update(plaintextArgonHash, 'utf8', 'base64');
  enc += cipher.final('base64');
  const tagBuf = cipher.getAuthTag(); // 16 bytes = 32 hex chars

  return JSON.stringify({
    data: enc,
    method: 'aes-128-gcm',
    iv: ivBuf.toString('hex'), // 24 hex chars
    tag: tagBuf.toString('hex'), // 32 hex chars
    version: '1'
  });
}

async function runTests() {
  console.log('========================================================');
  console.log(' Starting Tap-It Backend Automated Verification Suite');
  console.log('========================================================');

  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  [PASS] ${message}`);
      passed++;
    } else {
      console.error(`  [FAIL] ${message}`);
      failed++;
    }
  }

  try {
    // 1. Connect to isolated test database
    console.log(`\nConnecting to isolated test database: ${TEST_DB_URI}...`);
    await mongoose.connect(TEST_DB_URI);
    console.log('Connected to test DB.');

    // Clean test database before running
    console.log('Cleaning test database collections...');
    const collections = await mongoose.connection.db.collections();
    for (let c of collections) {
      await c.deleteMany({});
    }

    // Start HTTP server on test port
    server = app.listen(TEST_PORT);
    await new Promise((resolve) => server.once('listening', resolve));
    console.log(`Test server running on port ${TEST_PORT}.\n`);

    // TEST 1: Health check
    console.log('--- Test 1: Health Check ---');
    const health = await req('GET', '/api/health');
    assert(health.statusCode === 200, 'Health endpoint returns 200 OK');
    assert(health.data.database && health.data.database.status === 'connected', 'Database status is connected');

    // TEST 2: Registration
    console.log('\n--- Test 2: User Authentication & Registration ---');
    const regRes = await req('POST', '/api/auth/register', {
      email: 'alice@example.com',
      password: 'AliceSecurePassword123!',
      name: 'Alice Cooper',
      phone: '+1234567890'
    });
    assert(regRes.statusCode === 201, 'User Alice registered successfully (201)');
    assert(regRes.data.token, 'Registration returns JWT token');
    assert(regRes.data.user.email === 'alice@example.com', 'User email matches');
    assert(regRes.data.user.$id || regRes.data.user._id, 'User ID assigned');
    assert(!regRes.data.user.password, 'Password not leaked in response');

    const aliceToken = regRes.data.token;
    const aliceId = regRes.data.user._id || regRes.data.user.$id;

    // Duplicate Registration prevention
    const dupRes = await req('POST', '/api/auth/register', {
      email: 'alice@example.com',
      password: 'AnotherPassword'
    });
    assert(dupRes.statusCode === 409 || dupRes.statusCode === 400, 'Duplicate email registration rejected');

    // TEST 3: Login with correct & incorrect credentials
    console.log('\n--- Test 3: Login Verification ---');
    const loginFail = await req('POST', '/api/auth/login', {
      email: 'alice@example.com',
      password: 'WrongPassword'
    });
    assert(loginFail.statusCode === 401, 'Invalid password rejected (401)');

    const loginSuccess = await req('POST', '/api/auth/login', {
      email: 'alice@example.com',
      password: 'AliceSecurePassword123!'
    });
    assert(loginSuccess.statusCode === 200, 'Valid login returns 200 OK');
    assert(loginSuccess.data.token, 'Login returns JWT token');

    // TEST 4: Current user (/api/auth/me)
    const meRes = await req('GET', '/api/auth/me', null, aliceToken);
    assert(meRes.statusCode === 200, 'Current user profile fetched successfully');
    assert(meRes.data.user.email === 'alice@example.com', 'User profile email verified');

    // TEST 5: Register User Bob for isolation testing
    const bobReg = await req('POST', '/api/auth/register', {
      email: 'bob@example.com',
      password: 'BobSecurePassword123!',
      name: 'Bob Marley'
    });
    assert(bobReg.statusCode === 201, 'User Bob registered successfully');
    const bobToken = bobReg.data.token;
    const bobId = bobReg.data.user._id || bobReg.data.user.$id;

    // TEST 6: Profiles API
    console.log('\n--- Test 4: Profile Management ---');
    const myProfile = await req('GET', '/api/profiles/me', null, aliceToken);
    assert(myProfile.statusCode === 200, 'Alice can fetch her profile document');

    const updateProfile = await req('PUT', '/api/profiles/me', {
      name: 'Alice C. Wonderland',
      monthlySalary: 75000,
      currency: 'EUR'
    }, aliceToken);
    assert(updateProfile.statusCode === 200, 'Alice updated her profile');
    assert(updateProfile.data.monthlySalary === 75000, 'Updated monthlySalary verified');

    const searchProfile = await req('GET', '/api/profiles/search?q=Alice', null, bobToken);
    assert(searchProfile.statusCode === 200, 'Bob can search profile by name');
    const searchDocs = searchProfile.data.documents || searchProfile.data;
    assert(Array.isArray(searchDocs) && searchDocs.length > 0, 'Found Alice in profile search');

    // TEST 7: Category CRUD
    console.log('\n--- Test 5: Category CRUD & Increment ---');
    const catRes = await req('POST', '/api/categories', {
      name: 'Groceries',
      icon: 'cart',
      type: 'expense'
    }, aliceToken);
    assert(catRes.statusCode === 201, 'Category created');
    const catId = catRes.data.$id || catRes.data._id;

    assert((await req('POST', `/api/categories/${catId}/increment`, null, bobToken)).statusCode === 404,
      'Another account cannot update categories');
    const catInc = await req('POST', `/api/categories/${catId}/increment`, null, aliceToken);
    assert(catInc.statusCode === 200, 'Category usage incremented');
    assert(catInc.data.usageCount === 1, 'Category usage count is 1');

    const catList = await req('GET', '/api/categories', null, aliceToken);
    const catDocs = catList.data.documents || catList.data;
    assert(catList.statusCode === 200 && Array.isArray(catDocs) && catDocs.length >= 1, 'Categories listed');

    // TEST 8: Item CRUD
    console.log('\n--- Test 6: Item CRUD & Increment ---');
    const itemRes = await req('POST', '/api/items', {
      title: 'Milk',
      categoryId: catId,
      amount: 4.5
    }, aliceToken);
    assert(itemRes.statusCode === 201, 'Item created');
    const itemId = itemRes.data.$id || itemRes.data._id;

    assert((await req('POST', `/api/items/${itemId}/increment`, null, bobToken)).statusCode === 404,
      'Another account cannot update items');
    const itemInc = await req('POST', `/api/items/${itemId}/increment`, null, aliceToken);
    assert(itemInc.statusCode === 200, 'Item usage incremented');
    assert(itemInc.data.usageCount === 1, 'Item usage count is 1');

    // TEST 9: Transactions & Isolation & Reset
    console.log('\n--- Test 7: Transactions & Isolation & Reset ---');
    const txRes = await req('POST', '/api/transactions', {
      amount: 45.5,
      type: 'expense',
      category: 'Groceries',
      note: 'Weekly market run',
      date: '2026-11-20T10:00:00.000Z',
      month: 11,
      year: 2026
    }, aliceToken);
    assert(txRes.statusCode === 201, 'Transaction created for Alice');
    const txId = txRes.data.$id || txRes.data._id;

    const aliceTxs = await req('GET', '/api/transactions?month=11&year=2026', null, aliceToken);
    assert(aliceTxs.statusCode === 200 && aliceTxs.data.length === 1, 'Alice sees her transaction');

    // Verify Bob CANNOT see Alice's transaction
    const bobTxs = await req('GET', '/api/transactions?month=11&year=2026', null, bobToken);
    assert(bobTxs.statusCode === 200 && bobTxs.data.length === 0, 'Data isolation: Bob cannot see Alice transactions');

    // Bob cannot delete Alice's transaction
    const bobDelAliceTx = await req('DELETE', `/api/transactions/${txId}`, null, bobToken);
    assert(bobDelAliceTx.statusCode === 404, 'Data isolation: Bob cannot delete Alice transaction (404)');

    // TEST 10: Ledger Transactions & Reset
    console.log('\n--- Test 8: Ledger Transactions & Reset ---');
    const ledgerRes = await req('POST', '/api/ledger', {
      amount: 150.0,
      type: 'lent',
      person: 'Charlie',
      description: 'Concert ticket advance'
    }, aliceToken);
    assert(ledgerRes.statusCode === 201, 'Ledger transaction created');
    const ledgerId = ledgerRes.data.$id || ledgerRes.data._id;

    assert((await req('PATCH', `/api/ledger/${ledgerId}/status`, { status: 'cleared' }, bobToken)).statusCode === 404,
      'Another account cannot update ledger');
    const updateLedger = await req('PATCH', `/api/ledger/${ledgerId}/status`, { status: 'cleared' }, aliceToken);
    assert(updateLedger.statusCode === 200 && updateLedger.data.status === 'cleared', 'Ledger status updated to cleared');

    const updatePerson = await req('PUT', '/api/ledger/person', { oldName: 'Charlie', newName: 'Charles' }, aliceToken);
    assert(updatePerson.statusCode === 200, 'Ledger person renamed across records');

    // Test DELETE /api/ledger (User-scoped reset)
    const resetLedger = await req('DELETE', '/api/ledger', null, aliceToken);
    assert(resetLedger.statusCode === 200, 'DELETE /api/ledger resets Alice ledger records');
    const afterResetLedger = await req('GET', '/api/ledger', null, aliceToken);
    assert(afterResetLedger.statusCode === 200 && afterResetLedger.data.length === 0, 'Alice ledger is now empty');

    // TEST 11: Investments, Transactions, Pagination & Isolation
    console.log('\n--- Test 9: Investments & Investment Transactions ---');
    const invRes = await req('POST', '/api/investments', {
      name: 'Tech Index Fund',
      amount: 5000,
      type: 'Mutual Funds',
      currentAmount: 5400
    }, aliceToken);
    assert(invRes.statusCode === 201, 'Investment created');
    const invId = invRes.data.$id || invRes.data._id;

    const invUpdate = await req('PUT', `/api/investments/${invId}`, { currentAmount: 5600 }, aliceToken);
    assert(invUpdate.statusCode === 200 && invUpdate.data.currentAmount === 5600, 'Investment current value updated');

    // Create an investment transaction under this investment
    const invTxRes = await req('POST', '/api/investments/transactions', {
      investmentId: invId,
      type: 'buy',
      amount: 2500,
      quantity: 50,
      pricePerUnit: 50,
      note: 'Initial tranche'
    }, aliceToken);
    assert(invTxRes.statusCode === 201, 'Investment transaction created for Alice');
    const invTxId = invTxRes.data.$id || invTxRes.data._id;

    // Reject transaction creation by Bob referencing Alice's investment
    const bobCrossTx = await req('POST', '/api/investments/transactions', {
      investmentId: invId,
      type: 'buy',
      amount: 500
    }, bobToken);
    assert(bobCrossTx.statusCode === 404, 'Bob cannot create transaction for Alice investment (404)');

    // Fetch transactions filtered by investmentId
    const aliceInvTxs = await req('GET', `/api/investments/transactions?investmentId=${invId}`, null, aliceToken);
    assert(aliceInvTxs.statusCode === 200 && aliceInvTxs.data.length === 1, 'Alice fetches transactions for specific investment');
    assert(aliceInvTxs.data[0].amount === 2500, 'Transaction amount matches');

    // Data isolation: Bob cannot see Alice investment transactions
    const bobInvTxs = await req('GET', `/api/investments/transactions?investmentId=${invId}`, null, bobToken);
    assert(bobInvTxs.statusCode === 200 && bobInvTxs.data.length === 0, 'Bob cannot view Alice investment transactions');

    // Bob cannot delete Alice investment transaction
    const bobDelInvTx = await req('DELETE', `/api/investments/transactions/${invTxId}`, null, bobToken);
    assert(bobDelInvTx.statusCode === 404, 'Bob cannot delete Alice investment transaction (404)');

    // Test deterministic cursor pagination across multiple transactions with identical timestamps
    const sameTimestamp = new Date('2026-11-25T10:00:00.000Z');
    const createdBatchIds = [];
    for (let i = 1; i <= 5; i++) {
      const bRes = await req('POST', '/api/investments/transactions', {
        investmentId: invId,
        type: 'buy',
        amount: 100 * i,
        quantity: i,
        dateTime: sameTimestamp.toISOString(),
        note: `Batch ${i}`
      }, aliceToken);
      assert(bRes.statusCode === 201, `Batch transaction ${i} created with identical timestamp`);
      createdBatchIds.push(bRes.data.$id || bRes.data._id);
    }

    // Fetch page 1 (pageSize = 2)
    const page1 = await req('GET', `/api/investments/transactions?investmentId=${invId}&limit=2`, null, aliceToken);
    assert(page1.statusCode === 200 && page1.data.length === 2, 'Page 1 returns exactly 2 records');
    const page1LastId = page1.data[1].$id || page1.data[1]._id;

    // Fetch page 2 (pageSize = 2) using lastId from page 1
    const page2 = await req('GET', `/api/investments/transactions?investmentId=${invId}&lastId=${page1LastId}&limit=2`, null, aliceToken);
    assert(page2.statusCode === 200 && page2.data.length === 2, 'Page 2 returns exactly 2 records with tie-breaker');
    const page2LastId = page2.data[1].$id || page2.data[1]._id;

    // Fetch page 3 (remaining records) using lastId from page 2
    const page3 = await req('GET', `/api/investments/transactions?investmentId=${invId}&lastId=${page2LastId}&limit=2`, null, aliceToken);
    assert(page3.statusCode === 200, 'Page 3 query returned 200 OK');

    // Aggregate all paginated items and verify: no missing, no duplicate records
    const paginatedIds = [
      ...page1.data.map(d => d.$id || d._id),
      ...page2.data.map(d => d.$id || d._id),
      ...page3.data.map(d => d.$id || d._id)
    ];
    const uniquePaginatedIds = new Set(paginatedIds);
    assert(paginatedIds.length === uniquePaginatedIds.size, 'Pagination returned no duplicate records');
    
    // Total transactions should include invTxId + 5 batch transactions = 6
    assert(paginatedIds.length === 6, 'Pagination retrieved all 6 records across pages');
    for (let id of createdBatchIds) {
      assert(uniquePaginatedIds.has(id), `Paginated set contains batch transaction ID ${id}`);
    }

    // Test DELETE /api/investments (User-scoped reset cascades to transactions)
    const resetInv = await req('DELETE', '/api/investments', null, aliceToken);
    assert(resetInv.statusCode === 200, 'DELETE /api/investments resets Alice investments');
    const afterResetInv = await req('GET', '/api/investments', null, aliceToken);
    assert(afterResetInv.statusCode === 200 && afterResetInv.data.length === 0, 'Alice investments list is now empty');
    const afterResetTxs = await req('GET', '/api/investments/transactions', null, aliceToken);
    assert(afterResetTxs.statusCode === 200 && afterResetTxs.data.length === 0, 'Investment transactions cascaded on reset');

    // TEST 12: Notifications
    console.log('\n--- Test 10: Notifications ---');
    const notifRes = await req('POST', '/api/notifications', {
      title: 'Welcome!',
      message: 'Welcome to Tap-It financial manager.',
      type: 'info'
    }, aliceToken);
    assert(notifRes.statusCode === 201, 'Notification created');
    const notifId = notifRes.data.$id || notifRes.data._id;

    const notifRead = await req('PATCH', `/api/notifications/${notifId}/read`, null, aliceToken);
    assert(notifRead.statusCode === 200 && notifRead.data.isRead === true, 'Notification marked as read');

    // TEST 13: Dutch Operations (Join, Status, Reset, Security)
    console.log('\n--- Test 11: Dutch Splitting Enhanced Operations ---');
    const groupRes = await req('POST', '/api/dutch/groups', {
      name: 'Weekend Trip',
      members: [aliceId] // Only Alice initially
    }, aliceToken);
    assert(groupRes.statusCode === 201, 'Dutch group created');
    const groupId = groupRes.data.$id || groupRes.data._id;
    const inviteCode = groupRes.data.inviteCode;
    assert(inviteCode, 'Group generated an inviteCode');

    // Non-member Bob cannot add expense before joining
    const bobUnauthorizedExp = await req('POST', `/api/dutch/groups/${groupId}/expenses`, {
      description: 'Snacks',
      amount: 40
    }, bobToken);
    assert(bobUnauthorizedExp.statusCode === 403, 'Unauthorized user cannot add expense to group (403)');

    // Non-member Bob cannot record settlement before joining
    const bobUnauthorizedSettle = await req('POST', `/api/dutch/groups/${groupId}/settlements`, {
      toUserId: aliceId,
      amount: 20
    }, bobToken);
    assert(bobUnauthorizedSettle.statusCode === 403, 'Unauthorized user cannot settle debt in group (403)');

    // Bob joins via invite code
    const bobJoin = await req('POST', '/api/dutch/groups/join', { inviteCode }, bobToken);
    assert(bobJoin.statusCode === 200, 'Bob joins group via inviteCode (200)');
    assert(bobJoin.data.members.includes(bobId), 'Bob is now in group members array');

    // Now Alice creates expense
    const expRes = await req('POST', `/api/dutch/groups/${groupId}/expenses`, {
      description: 'Cabin Rental',
      amount: 300,
      paidBy: aliceId
    }, aliceToken);
    assert(expRes.statusCode === 201, 'Dutch expense created');
    const expId = expRes.data.$id || expRes.data._id;

    // Update expense status
    const updateExp = await req('PATCH', `/api/dutch/expenses/${expId}/status`, { status: 'settled' }, aliceToken);
    assert(updateExp.statusCode === 200 && updateExp.data.status === 'settled', 'Dutch expense status updated to settled');

    // Bob records settlement
    const settleRes = await req('POST', `/api/dutch/groups/${groupId}/settlements`, {
      fromUserId: bobId,
      toUserId: aliceId,
      amount: 150
    }, bobToken);
    assert(settleRes.statusCode === 201, 'Dutch settlement recorded');
    const settleId = settleRes.data.$id || settleRes.data._id;

    // Update settlement status
    const updateSettle = await req('PATCH', `/api/dutch/settlements/${settleId}/status`, { status: 'verified' }, aliceToken);
    assert(updateSettle.statusCode === 200 && updateSettle.data.status === 'verified', 'Dutch settlement status updated to verified');

    // Test DELETE /api/dutch (user-scoped reset)
    const resetDutch = await req('DELETE', '/api/dutch', null, aliceToken);
    assert(resetDutch.statusCode === 200, 'DELETE /api/dutch executes successfully');

    // TEST 14: Goals
    console.log('\n--- Test 12: Goals ---');
    const goalRes = await req('POST', '/api/goals', {
      name: 'Emergency Fund',
      targetAmount: 10000,
      savedAmount: 2500,
      deadline: '2027-12-31T00:00:00.000Z'
    }, aliceToken);
    assert(goalRes.statusCode === 201, 'Goal created');
    const goalId = goalRes.data.$id || goalRes.data._id;

    assert((await req('PUT', `/api/goals/${goalId}`, { savedAmount: 1 }, bobToken)).statusCode === 404,
      'Another account cannot update goals');
    const goalUpdate = await req('PUT', `/api/goals/${goalId}`, { savedAmount: 3000 }, aliceToken);
    assert(goalUpdate.statusCode === 200 && goalUpdate.data.savedAmount === 3000, 'Goal progress updated');

    const goalDel = await req('DELETE', `/api/goals/${goalId}`, null, aliceToken);
    assert(goalDel.statusCode === 200, 'Goal deleted');

    // TEST 15: Genuine Appwrite AES-128-GCM Password Envelope Decryption & Transparent Upgrade
    console.log('\n--- Test 13: Appwrite AES-128-GCM Password Envelope Decryption & Upgrade ---');
    const legacyPlaintext = 'AppwriteOriginalPassword2026!';
    const underlyingArgonHash = await hashPassword(legacyPlaintext);
    
    // Synthesize an exact Appwrite-compatible envelope (12-byte hex IV, 16-byte hex tag, base64 ciphertext)
    const legacyEnvelopeJson = createLegacyAppwriteEnvelope(underlyingArgonHash, TEST_APPWRITE_KEY);
    const parsedEnvelope = JSON.parse(legacyEnvelopeJson);
    assert(parsedEnvelope.iv.length === 24, 'Appwrite envelope IV is exactly 24 hexadecimal characters');
    assert(parsedEnvelope.tag.length === 32, 'Appwrite envelope tag is exactly 32 hexadecimal characters');

    // Test decryptAppwritePassword utility directly
    const decryptedArgon = decryptAppwritePassword(legacyEnvelopeJson, TEST_APPWRITE_KEY);
    assert(decryptedArgon === underlyingArgonHash, 'decryptAppwritePassword recovers exact Argon2 hash from envelope');

    // Test verifyPassword utility with envelope
    const matchSuccess = await verifyPassword(legacyEnvelopeJson, legacyPlaintext);
    assert(matchSuccess === true, 'verifyPassword successfully validates candidate password with encrypted envelope');

    const matchFail = await verifyPassword(legacyEnvelopeJson, 'WrongCandidatePassword123');
    assert(matchFail === false, 'verifyPassword correctly rejects invalid candidate password with envelope');

    // Insert a migrated legacy user into MongoDB with this encrypted envelope
    const legacyUserId = crypto.randomBytes(10).toString('hex');
    await User.create({
      _id: legacyUserId,
      name: 'Legacy User',
      email: 'legacy@example.com',
      password: legacyEnvelopeJson,
      status: true
    });

    // Test logging in with legacy user via HTTP API
    const legacyLoginRes = await req('POST', '/api/auth/login', {
      email: 'legacy@example.com',
      password: legacyPlaintext
    });
    assert(legacyLoginRes.statusCode === 200, 'Legacy user logs in successfully via /api/auth/login');
    assert(legacyLoginRes.data.token, 'Legacy user receives valid JWT on login');

    // Verify transparent password upgrade: User.password should now be direct Argon2id string in MongoDB
    const upgradedUser = await User.findById(legacyUserId).select('+password');
    assert(upgradedUser.password.startsWith('$argon2id$'), 'Legacy user password automatically upgraded to native Argon2id string');
    assert(!upgradedUser.password.startsWith('{'), 'Old JSON envelope removed from database');

    // TEST 16: Profile Photo Multipart Upload & Synchronization
    console.log('\n--- Test 14: Profile Photo Multipart Upload & Synchronization ---');
    // Generate a minimal valid 1x1 PNG image buffer
    const minimalPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    );

    const uploadRes = await uploadMultipart(
      '/api/upload/profile',
      'image',
      'avatar.png',
      minimalPng,
      'image/png',
      aliceToken
    );
    console.log('Upload success response data:', JSON.stringify(uploadRes.data));
    assert(uploadRes.statusCode === 200, 'Profile image uploaded successfully via multipart/form-data (200)');
    assert(uploadRes.data.data && uploadRes.data.data.photoUrl, 'Response contains public photoUrl');

    const newPhotoUrl = uploadRes.data.data.photoUrl;

    // Check User document in MongoDB
    const aliceUserDoc = await User.findById(aliceId);
    assert(aliceUserDoc.photoUrl === newPhotoUrl, 'User document photoUrl synchronized');

    // Check Profile document in MongoDB
    const aliceProfileDoc = await Profile.findOne({ userId: aliceId });
    assert(aliceProfileDoc && aliceProfileDoc.photoUrl === newPhotoUrl, 'Profile document photoUrl synchronized');

    // Test Profile Photo Replacement (upload a second image)
    const minimalPng2 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    const replaceRes = await uploadMultipart(
      '/api/upload/profile',
      'image',
      'avatar2.png',
      minimalPng2,
      'image/png',
      aliceToken
    );
    assert(replaceRes.statusCode === 200, 'Profile image replacement succeeded (200)');
    const replacedPhotoUrl = replaceRes.data.data.photoUrl;
    assert(replacedPhotoUrl !== newPhotoUrl, 'Photo URL updated to new filename on replacement');

    const aliceReplacedUser = await User.findById(aliceId);
    const aliceReplacedProfile = await Profile.findOne({ userId: aliceId });
    assert(aliceReplacedUser.photoUrl === replacedPhotoUrl, 'User document has replaced photoUrl');
    assert(aliceReplacedProfile.photoUrl === replacedPhotoUrl, 'Profile document has replaced photoUrl');

    const forgedNotice = await req('POST', '/api/notifications', {
      userId: aliceId, title: 'Test', message: 'Test', type: 'general',
    }, bobToken);
    assert(forgedNotice.statusCode === 403, 'Arbitrary cross-account notification rejected');
    const directory = await req('POST', '/api/profiles/batch', { userIds: [aliceId] }, bobToken);
    assert(directory.statusCode === 200 && directory.data.documents.length === 1 &&
      !('banks' in directory.data.documents[0]) && !('primaryPaymentMethods' in directory.data.documents[0]),
      'Contact lookup omits private payment settings');

    // Test Delete Profile Photo
    assert((await req('POST', '/api/auth/logout', null, bobToken)).statusCode === 200,
      'Logout revokes the departing server session');
    assert((await req('GET', '/api/transactions', null, bobToken)).statusCode === 401,
      'Logged out token is rejected on a financial endpoint');
    const deletePhotoRes = await req('DELETE', '/api/upload/profile', null, aliceToken);
    assert(deletePhotoRes.statusCode === 200, 'Profile photo deleted successfully (200)');

    const aliceDeletedUser = await User.findById(aliceId);
    const aliceDeletedProfile = await Profile.findOne({ userId: aliceId });
    assert(aliceDeletedUser.photoUrl === null, 'User photoUrl nullified in database');
    assert(aliceDeletedProfile.photoUrl === null, 'Profile photoUrl nullified in database');

  } catch (err) {
    console.error('Unexpected test error:', err);
    failed++;
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      console.log('\nTest HTTP server closed.');
    }
    if (mongoose.connection.readyState !== 0) {
      try {
        await mongoose.connection.db.dropDatabase();
        console.log('Test database dropped cleanly.');
      } catch (dropErr) {
        console.warn('Could not drop test DB:', dropErr.message);
      }
      await mongoose.disconnect();
      console.log('Disconnected from MongoDB.');
    }

    console.log('\n========================================================');
    console.log(` Test Summary: ${passed} Passed, ${failed} Failed`);
    console.log('========================================================');

    process.exit(failed > 0 ? 1 : 0);
  }
}

runTests();
