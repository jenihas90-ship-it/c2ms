const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const db = require('../db');

// Register endpoint
router.post('/register', async (req, res) => {
    const { username, email, password, role } = req.body;

    if (!username || !email || !password) {
        return res.status(400).json({ error: 'Username, email, and password are required.' });
    }

    // Enforce strong password policy: >= 8 chars, >= 1 lowercase letter, >= 1 special character
    if (
        typeof password !== 'string' ||
        password.length < 8 ||
        !/[a-z]/.test(password) ||
        !/[^A-Za-z0-9\s]/.test(password)
    ) {
        return res.status(400).json({
            error: 'Password must be at least 8 characters long and include at least 1 lowercase letter and 1 special character.'
        });
    }

    const cleanUsername = String(username).trim();
    const cleanEmail = String(email).trim().toLowerCase();

    // Validate role
    const validRoles = ['CITIZEN', 'CLERK', 'JUDGE', 'ADMIN', 'RESPONDENT'];
    const userRole = validRoles.includes(role?.toUpperCase()) ? role.toUpperCase() : 'CITIZEN';

    try {
        // Check if user exists (case-insensitive for both username and email)
        const existingUser = await db.get(
            'SELECT id FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)',
            [cleanUsername, cleanEmail]
        );

        if (existingUser) {
            return res.status(400).json({ error: 'Username or email already exists.' });
        }

        // Hash password
        const saltRounds = 10;
        const hashedPassword = await bcrypt.hash(password, saltRounds);

        // Insert user
        const result = await db.run(
            'INSERT INTO users (username, email, password, role) VALUES (?, ?, ?, ?)',
            [cleanUsername, cleanEmail, hashedPassword, userRole]
        );

        // Sync newly registered user to Vercel Blob store for cross-worker persistence
        try {
            await db.syncUserToBlob({
                id: result.id,
                username: cleanUsername,
                email: cleanEmail,
                password: hashedPassword,
                role: userRole,
                created_at: new Date().toISOString()
            });
        } catch (blobErr) {
            console.warn('[auth] syncUserToBlob failed (non-fatal):', blobErr.message);
        }

        // Auto-login: create session immediately after registration
        req.session.userId = result.id;
        req.session.username = cleanUsername;
        req.session.role = userRole;

        const redirectUrl = userRole === 'RESPONDENT' ? '/respondent.html' : '/dashboard.html';

        res.status(201).json({
            message: 'Account created successfully!',
            userId: result.id,
            redirectUrl
        });
    } catch (err) {
        console.error('Registration error:', err);
        res.status(500).json({ error: 'Registration failed: ' + err.message });
    }
});

// Login endpoint
router.post('/login', async (req, res) => {
    const { loginIdentifier, password } = req.body; // username or email

    if (!loginIdentifier || !password) {
        return res.status(400).json({ error: 'Username/email and password are required.' });
    }

    try {
        // Look up user (case-insensitive for email or username)
        const cleanIdentifier = loginIdentifier.trim();
        let user = await db.get(
            'SELECT * FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)',
            [cleanIdentifier, cleanIdentifier]
        );

        // If user was not found locally, force rehydrate from cms_users.json
        // to catch users registered seconds ago on another serverless worker instance
        if (!user) {
            try {
                const database = await db.getDb();
                await db.ensureUsersRehydrated(database, true);
                user = await db.get(
                    'SELECT * FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)',
                    [cleanIdentifier, cleanIdentifier]
                );
            } catch (_) { }
        }

        if (!user) {
            return res.status(401).json({ error: 'Invalid username/email or password.' });
        }

        // Validate password
        const isPasswordValid = await bcrypt.compare(password, user.password);
        if (!isPasswordValid) {
            return res.status(401).json({ error: 'Invalid username/email or password.' });
        }

        // Save session details
        req.session.userId = user.id;
        req.session.username = user.username;
        req.session.role = user.role;

        // Role-based redirect destination
        const redirectUrl = user.role === 'RESPONDENT' ? '/respondent.html' : '/dashboard.html';

        res.json({
            message: 'Login successful!',
            redirectUrl,
            user: {
                id: user.id,
                username: user.username,
                email: user.email,
                role: user.role
            }
        });
    } catch (err) {
        console.error('Login error:', err);
        res.status(500).json({ error: 'Login failed: ' + err.message });
    }
});

// Logout endpoint
router.post('/logout', (req, res) => {
    req.session = null; // cookie-session: setting to null clears the cookie
    res.json({ message: 'Logout successful.' });
});

// Get current user session
router.get('/me', (req, res) => {
    if (req.session && req.session.userId) {
        res.json({
            loggedIn: true,
            user: {
                id: req.session.userId,
                username: req.session.username,
                role: req.session.role
            }
        });
    } else {
        res.json({ loggedIn: false });
    }
});

module.exports = router;
