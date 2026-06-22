const express = require('express');
const bcrypt = require('bcryptjs');
const supabase = require('../config/supabase');

const router = express.Router();

// Register
router.post('/register', async (req, res) => {
  const { fullName, email, phone, password } = req.body;

  // Basic input validation — prevents undefined values from reaching
  // bcrypt/Supabase and causing confusing 500 errors.
  if (!fullName || !email || !password) {
    return res.status(400).json({
      success: false,
      message: 'Full name, email, and password are required.'
    });
  }

  if (password.length < 6) {
    return res.status(400).json({
      success: false,
      message: 'Password must be at least 6 characters long.'
    });
  }

  try {
    // Check for an existing account with this email first, so a duplicate
    // doesn't crash on a DB constraint error or silently create a second
    // account with the same email.
    const { data: existingUser, error: lookupError } = await supabase
      .from('users')
      .select('id')
      .eq('email', email)
      .maybeSingle();

    if (lookupError) {
      return res.status(500).json({ success: false, message: lookupError.message });
    }

    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email already exists.'
      });
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    // FIX: the users table column is "name", not "fullName" — that
    // mismatch was causing "Could not find the 'fullName' column" errors.
    // .select() added — by default, Supabase's insert() does NOT return
    // the inserted row, so `data` would be null and `data[0]` would throw.
    const { data, error } = await supabase
      .from('users')
      .insert([{ name: fullName, email, phone, password: hashedPassword }])
      .select();

    if (error) {
      return res.status(500).json({ success: false, message: error.message });
    }

    const newUser = data[0];

    // Never send the hashed password back to the client.
    res.status(201).json({
      success: true,
      user: {
        id: newUser.id,
        fullName: newUser.name,
        email: newUser.email,
        phone: newUser.phone
      }
    });

  } catch (err) {
    res.status(500).json({ success: false, message: 'Registration failed. Please try again.' });
  }
});

// Login
router.post('/login', async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({
      success: false,
      message: 'Email and password are required.'
    });
  }

  try {
    const { data, error } = await supabase
      .from('users')
      .select('*')
      .eq('email', email)
      .maybeSingle();

    if (error) {
      return res.status(500).json({ success: false, message: error.message });
    }

    if (!data) {
      return res.status(401).json({ success: false, message: 'Invalid email or password' });
    }

    const isMatch = await bcrypt.compare(password, data.password);

    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Invalid email or password' });
    }

    res.json({
      success: true,
      user: {
        id: data.id,
        fullName: data.name,
        email: data.email,
        phone: data.phone
      }
    });

  } catch (err) {
    res.status(500).json({ success: false, message: 'Login failed. Please try again.' });
  }
});

module.exports = router;