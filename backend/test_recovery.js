const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const User = require('./src/models/User');
const { requestRecovery, resetPassword } = require('./src/controllers/authController');
const { verifyPassword } = require('./src/utils/password');

test('password recovery enforces expiry, attempt limits, and atomic consumption', async t => {
  await mongoose.connect(process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017/tapit_test_db');
  const id = crypto.randomUUID();
  const email = id + '@example.test';
  t.after(async () => {
    await User.deleteOne({ _id: id });
    await mongoose.disconnect();
  });
  await User.create({ _id: id, email, password: 'unchanged' });
  let code;
  let deliveries = 0;
  t.mock.method(global, 'fetch', async (_, options) => {
    deliveries++;
    const message = JSON.parse(options.body);
    assert.deepEqual(message.to, [email]);
    code = message.text.match(/\b\d{6}\b/)[0];
    return { ok: true };
  });
  async function call(handler, body) {
    const res = { statusCode: 200, status(n) { this.statusCode = n; return this; }, json(data) { this.data = data; return this; } };
    return handler({ body }, res);
  }
  const request = () => call(requestRecovery, { email });
  const reset = supplied => call(resetPassword, { email, code: supplied, password: 'replacement' });
  const expire = () => User.updateOne({ _id: id }, { $set: { 'recovery.expiresAt': new Date(0) } });
  delete process.env.RECOVERY_OTP_SECRET;
  assert.equal((await request()).statusCode, 503);
  process.env.RECOVERY_OTP_SECRET = crypto.randomBytes(32).toString('hex');
  process.env.RESEND_API_KEY = 'test';
  process.env.RECOVERY_FROM_EMAIL = 'sender@example.test';
  assert.equal((await reset(undefined)).statusCode, 400);
  const accepted = await request();
  assert.equal(accepted.statusCode, 202);
  const unknown = await call(requestRecovery, { email: 'missing-' + email });
  assert.deepEqual(unknown.data, accepted.data);
  await request();
  assert.equal(deliveries, 1);
  const wrong = code === '000000' ? '000001' : '000000';
  await Promise.all(Array.from({length: 8}, () => reset(wrong)));
  assert.equal((await reset(code)).statusCode, 400);
  assert.equal((await User.findById(id).select('+recovery')).recovery.attempts, 5);
  await expire();
  await request();
  await expire();
  assert.equal((await reset(code)).statusCode, 400);
  assert.equal((await User.findById(id).select('+password')).password, 'unchanged');
  await request();
  const concurrent = await Promise.all([reset(code), reset(code)]);
  assert.deepEqual(concurrent.map(r => r.statusCode).sort(), [200, 400]);
  assert.equal((await reset(code)).statusCode, 400);
  assert.ok(await verifyPassword((await User.findById(id).select('+password')).password, 'replacement'));
});
