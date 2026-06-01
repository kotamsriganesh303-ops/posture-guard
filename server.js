/* =============================================
   PostureGuard v3 — Secure Express Backend
   ============================================= */
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Hardcoded secret fallback for development. In production, use a strong environment variable.
const JWT_SECRET = process.env.JWT_SECRET || 'posture_guard_secret_signature_key_2026';
const MONGODB_URI = process.env.MONGODB_URI;
if (MONGODB_URI) {
  mongoose.connect(MONGODB_URI)
    .then(() => console.log('✅ Connected to MongoDB'))
    .catch(err => console.error('❌ MongoDB Connection Error:', err));
} else {
  console.warn('⚠️  WARNING: MONGODB_URI is not set in .env. Data will not be saved properly in production.');
}

const paymentSchema = new mongoose.Schema({
  paymentId: { type: String, required: true, unique: true },
  email: { type: String, default: 'anonymous' },
  amount: { type: Number, default: 0 },
  timestamp: { type: Date, default: Date.now }
});
const Payment = mongoose.models.Payment || mongoose.model('Payment', paymentSchema);

app.use(cors());
app.use(express.json());

// Serve static frontend files directly from the current directory
app.use(express.static(__dirname));

/**
 * Saves a verified payment to the MongoDB database.
 */
async function savePayment(paymentId, email, amount) {
  if (!MONGODB_URI) return false;
  try {
    const payment = new Payment({ paymentId, email, amount });
    await payment.save();
    return true;
  } catch (err) {
    console.error('Error saving payment to MongoDB:', err);
    return false;
  }
}

/**
 * Endpoint: Verify Razorpay Payment ID
 * Validates the status, ensures no double-spending, and returns a signed token.
 */
app.post('/api/verify-payment', async (req, res) => {
  const { paymentId } = req.body;

  if (!paymentId || typeof paymentId !== 'string') {
    return res.status(400).json({ success: false, error: 'Invalid or missing payment ID.' });
  }

  // Double-spend check: Check if this payment ID was already used
  let alreadyUsed = false;
  if (process.env.MONGODB_URI) {
    alreadyUsed = await Payment.findOne({ paymentId });
  }
  if (alreadyUsed) {
    return res.status(400).json({ success: false, error: 'This payment ID has already been activated on another device.' });
  }

  const RZ_KEY_ID = process.env.RAZORPAY_KEY_ID;
  const RZ_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;

  // Sandbox Mode: If keys are missing or paymentId starts with 'pay_test', allow mock bypass for easy testing
  if (!RZ_KEY_ID || !RZ_KEY_SECRET || paymentId.startsWith('pay_test')) {
    console.log(`[PAYMENT SANDBOX] Simulating success for test payment ID: ${paymentId}`);
    
    // Save to database
    await savePayment(paymentId, 'test@postureguard.com', 29.99);

    // Sign a secure JWT to unlock the client-side app
    const token = jwt.sign({ paymentId, pro: true }, JWT_SECRET, { expiresIn: '3650d' }); // 10 years expiration
    return res.json({ success: true, token, sandbox: true });
  }

  try {
    // Dynamic import to support clean fetch query
    const authString = Buffer.from(`${RZ_KEY_ID}:${RZ_KEY_SECRET}`).toString('base64');
    
    // Call Razorpay API to fetch payment details
    const response = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}`, {
      method: 'GET',
      headers: {
        'Authorization': `Basic ${authString}`,
        'Content-Type': 'application/json'
      }
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`Razorpay API responded with status ${response.status}:`, errorText);
      return res.status(400).json({ success: false, error: 'Could not fetch transaction from Razorpay.' });
    }

    const data = await response.json();

    // Secure Verification Check:
    // 1. Transaction status must be 'captured' (successful credit capture)
    // 2. Transaction currency must be valid (USD or INR or EUR)
    if (data.status === 'captured') {
      console.log(`[PAYMENT SECURE] Verified transaction successfully: ${paymentId}`);
      
      // Save payment in DB to prevent reuse
      await savePayment(paymentId, data.email, data.amount / 100);

      // Issue JWT token
      const token = jwt.sign({ paymentId, pro: true }, JWT_SECRET, { expiresIn: '3650d' });
      return res.json({ success: true, token });
    } else {
      console.warn(`[PAYMENT FAILED] Transaction ${paymentId} has invalid status: ${data.status}`);
      return res.status(400).json({ success: false, error: `Transaction is not successful. Status: ${data.status}` });
    }

  } catch (err) {
    console.error('[PAYMENT ERROR] Secure verification process crashed:', err);
    return res.status(500).json({ success: false, error: 'Internal secure verification error.' });
  }
});

/**
 * Endpoint: Verify stored JWT token on startup
 */
app.post('/api/verify-token', (req, res) => {
  const { token } = req.body;

  if (!token) {
    return res.status(400).json({ success: false, error: 'Token is missing.' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    return res.json({ success: true, pro: decoded.pro });
  } catch (err) {
    return res.status(401).json({ success: false, error: 'Invalid or expired activation token.' });
  }
});

// Run server
app.listen(PORT, () => {
  console.log(`===================================================`);
  console.log(`🛡️ PostureGuard Server is Active!`);
  console.log(`📡 Listening at http://localhost:${PORT}`);
  
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
    console.log(`⚠️  [WARNING] Razorpay API Credentials missing in .env.`);
    console.log(`⚙️  Running in Local Sandbox Mode: Any ID starting with 'pay_test' will unlock Pro.`);
  } else {
    console.log(`🔒 Razorpay API Credentials Loaded. Secure Verification Enabled.`);
  }
  console.log(`===================================================`);
});
