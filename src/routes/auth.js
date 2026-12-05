const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const db = require('../db');
const validators = require('../validators');
const { requireLogin } = require('../middleware/auth');

// Register endpoint (completely public)
router.post('/register', async (req, res) => {
    const body = req.body || {};
    const {
        username,
        email,
        password,
        role,
        full_name,
        name,
        phone,
        national_id_number,
        nationalIdNumber,
        nid,
        age,
        portal
    } = body;

    const rawFullName = full_name !== undefined ? full_name : name;
    const rawNid = national_id_number !== undefined
        ? national_id_number
        : (nationalIdNumber !== undefined ? nationalIdNumber : nid);

    const fieldErrors = {};

    const usernameCheck = validators.validateUsername(username, { required: true });
    if (!usernameCheck.valid) fieldErrors.username = usernameCheck.error;

    const emailCheck = validators.validateEmail(email, { required: true, fieldName: 'Email' });
    if (!emailCheck.valid) fieldErrors.email = emailCheck.error;

    const passwordCheck = validators.validatePassword(password, { required: true });
    if (!passwordCheck.valid) fieldErrors.password = passwordCheck.error;

    const nameCheck = validators.validatePersonName(rawFullName, { required: false, fieldName: 'Full name' });
    if (!nameCheck.valid) fieldErrors.full_name = nameCheck.error;

    const phoneCheck = validators.validateEthiopianPhone(phone, { required: false, fieldName: 'Phone number' });
    if (!phoneCheck.valid) fieldErrors.phone = phoneCheck.error;

    const nidCheck = validators.validateNumericOnly(rawNid, { required: false, fieldName: 'National ID number' });
    if (!nidCheck.valid) fieldErrors.national_id_number = nidCheck.error;

    const ageCheck = validators.validateNumericOnly(age, { required: false, fieldName: 'Age', min: 18, max: 120 });
    if (!ageCheck.valid) fieldErrors.age = ageCheck.error;

    // Validate & normalize role (supports complainant alias and defaults to CITIZEN)
    const rawRole = typeof role === 'string' ? role.trim().toUpperCase() : '';
    const roleAliasMap = { COMPLAINANT: 'CITIZEN' };
    const normalizedRole = roleAliasMap[rawRole] || rawRole;
    const validRoles = ['CITIZEN', 'CLERK', 'JUDGE', 'ADMIN', 'RESPONDENT'];
    let userRole = 'CITIZEN';
    if (normalizedRole) {
        if (!validRoles.includes(normalizedRole)) {
            fieldErrors.role = 'Invalid role selected.';
        } else {
            userRole = normalizedRole;
        }
    }

    if (Object.keys(fieldErrors).length > 0) {
        const firstErr = Object.values(fieldErrors)[0];
        return res.status(400).json({ error: firstErr, fieldErrors });
    }

    const cleanUsername = usernameCheck.value;
    const cleanEmail = emailCheck.value;

    // Strict portal restriction: Respondents must register via Respondent Portal when portal is explicitly 'main'
    if (portal && String(portal).toLowerCase() === 'main' && userRole === 'RESPONDENT') {
        return res.status(403).json({
            error: 'Respondents must register and sign in exclusively through the Respondent Portal.',
            redirectUrl: '/respondent.html',
            code: 'WRONG_PORTAL_RESPONDENT'
        });
    }

    try {
        // Check if user exists (case-insensitive for both username and email)
        const existingUser = await db.get(
            'SELECT id, username, email FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)',
            [cleanUsername, cleanEmail]
        );

        if (existingUser) {
            const emailTaken = existingUser.email && existingUser.email.toLowerCase() === cleanEmail.toLowerCase();
            const usernameTaken = existingUser.username && existingUser.username.toLowerCase() === cleanUsername.toLowerCase();
            const dupFieldErrors = {};
            if (emailTaken) dupFieldErrors.email = 'Email already exists.';
            if (usernameTaken) dupFieldErrors.username = 'Username already exists.';
            const dupMsg = emailTaken && !usernameTaken
                ? 'Email already exists.'
                : (usernameTaken && !emailTaken ? 'Username already exists.' : 'Username or email already exists.');
            return res.status(400).json({ error: dupMsg, fieldErrors: dupFieldErrors });
        }

        // Hash password
        const saltRounds = 10;
        const hashedPassword = await bcrypt.hash(password, saltRounds);

        // Insert user
        const result = await db.run(
            'INSERT INTO users (username, email, password, role, full_name, phone, national_id_number, age) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [
                cleanUsername,
                cleanEmail,
                hashedPassword,
                userRole,
                nameCheck.value || null,
                phoneCheck.value || null,
                nidCheck.value || null,
                ageCheck.value ? Number(ageCheck.value) : null
            ]
        );

        // Sync newly registered user to Vercel Blob store for cross-worker persistence
        try {
            await db.syncUserToBlob({
                id: result.id,
                username: cleanUsername,
                email: cleanEmail,
                password: hashedPassword,
                role: userRole,
                full_name: nameCheck.value || null,
                phone: phoneCheck.value || null,
                national_id_number: nidCheck.value || null,
                age: ageCheck.value ? Number(ageCheck.value) : null,
                created_at: new Date().toISOString()
            });
        } catch (blobErr) {
            console.warn('[auth] syncUserToBlob failed (non-fatal):', blobErr.message);
        }

        // Auto-login: create session immediately after registration
        req.session.userId = result.id;
        req.session.username = cleanUsername;
        req.session.email = cleanEmail;
        req.session.role = userRole;

        const redirectUrl = userRole === 'RESPONDENT' ? '/respondent.html' : '/dashboard.html';

        res.status(201).json({
            message: 'Account created successfully!',
            userId: result.id,
            role: userRole,
            redirectUrl
        });
    } catch (err) {
        console.error('Registration error:', err);
        const msg = err && err.message ? err.message : '';
        if (err.code === '23505' || /UNIQUE constraint|duplicate key/i.test(msg)) {
            if (/email/i.test(msg)) {
                return res.status(400).json({ error: 'Email already exists.', fieldErrors: { email: 'Email already exists.' } });
            }
            if (/username/i.test(msg)) {
                return res.status(400).json({ error: 'Username already exists.', fieldErrors: { username: 'Username already exists.' } });
            }
            return res.status(400).json({ error: 'Username or email already exists.' });
        }
        if (err.code === '23514' || /CHECK constraint/i.test(msg)) {
            return res.status(400).json({ error: 'Invalid account details or role provided.' });
        }
        if (err.code === '22P02') {
            return res.status(400).json({ error: 'Invalid numeric value provided.' });
        }
        if (err.code === 'DB_NOT_CONFIGURED') {
            return res.status(503).json({ error: msg });
        }
        res.status(500).json({ error: 'Registration failed: ' + msg });
    }
});

// Login endpoint
router.post('/login', async (req, res) => {
    const { loginIdentifier, password, portal } = req.body; // username or email

    if (!loginIdentifier || !password) {
        return res.status(400).json({ error: 'Username/email and password are required.' });
    }

    const cleanIdentifier = String(loginIdentifier).trim();
    if (cleanIdentifier.includes('@')) {
        const emailCheck = validators.validateEmail(cleanIdentifier, { required: true });
        if (!emailCheck.valid) {
            return res.status(400).json({ error: emailCheck.error });
        }
    }

    try {
        // Look up user (case-insensitive for email or username)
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

        // Strict Portal Role-Based Access Control
        const roleUpper = (user.role || '').toUpperCase();
        const reqPortal = portal ? String(portal).toLowerCase().trim() : '';

        if (reqPortal === 'respondent' && roleUpper !== 'RESPONDENT') {
            return res.status(403).json({
                error: 'Access Denied: Only Respondent accounts can sign in through the Respondent Portal. Please use the main login portal.',
                redirectUrl: '/?login=true',
                code: 'WRONG_PORTAL_MAIN'
            });
        }

        if (reqPortal && reqPortal !== 'respondent' && roleUpper === 'RESPONDENT') {
            return res.status(403).json({
                error: 'Access Denied: Respondents can only log in through the Respondent Portal. Redirecting you to the Respondent Portal.',
                redirectUrl: '/respondent.html',
                code: 'WRONG_PORTAL_RESPONDENT'
            });
        }

        // Save session details
        req.session.userId = user.id;
        req.session.username = user.username;
        req.session.email = user.email;
        req.session.role = user.role;

        // Role-based redirect destination
        const redirectUrl = roleUpper === 'RESPONDENT' ? '/respondent.html' : '/dashboard.html';

        res.json({
            message: 'Login successful!',
            redirectUrl,
            user: {
                id: user.id,
                username: user.username,
                email: user.email,
                role: user.role,
                full_name: user.full_name || null,
                phone: user.phone || null,
                national_id_number: user.national_id_number || null,
                age: user.age || null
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
router.get('/me', async (req, res) => {
    if (req.session && req.session.userId) {
        let userRow = null;
        try {
            userRow = await db.get(
                'SELECT id, username, email, role, full_name, phone, national_id_number, age FROM users WHERE id = ?',
                [req.session.userId]
            );
        } catch (_) { }
        res.json({
            loggedIn: true,
            user: userRow || {
                id: req.session.userId,
                username: req.session.username,
                role: req.session.role
            }
        });
    } else {
        res.json({ loggedIn: false });
    }
});

// Get logged-in user's full profile
router.get('/profile', requireLogin, async (req, res) => {
    try {
        const user = await db.get(
            'SELECT id, username, email, role, full_name, phone, national_id_number, age, created_at FROM users WHERE id = ?',
            [req.session.userId]
        );
        if (!user) return res.status(404).json({ error: 'User not found.' });
        res.json(user);
    } catch (err) {
        res.status(500).json({ error: 'Failed to load profile.' });
    }
});

// Update logged-in user's profile with strict validation
router.put('/profile', requireLogin, async (req, res) => {
    const { full_name, email, phone, national_id_number, age } = req.body;
    const fieldErrors = {};

    const nameCheck = validators.validatePersonName(full_name, { required: true, fieldName: 'Full name' });
    if (!nameCheck.valid) fieldErrors.full_name = nameCheck.error;

    const emailCheck = validators.validateEmail(email, { required: true, fieldName: 'Email' });
    if (!emailCheck.valid) fieldErrors.email = emailCheck.error;

    const phoneCheck = validators.validateEthiopianPhone(phone, { required: true, fieldName: 'Ethiopian phone number' });
    if (!phoneCheck.valid) fieldErrors.phone = phoneCheck.error;

    const nidCheck = validators.validateNumericOnly(national_id_number, { required: false, fieldName: 'National ID number' });
    if (!nidCheck.valid) fieldErrors.national_id_number = nidCheck.error;

    const ageCheck = validators.validateNumericOnly(age, { required: false, fieldName: 'Age', min: 18, max: 120 });
    if (!ageCheck.valid) fieldErrors.age = ageCheck.error;

    if (Object.keys(fieldErrors).length > 0) {
        return res.status(400).json({ error: Object.values(fieldErrors)[0], fieldErrors });
    }

    try {
        const duplicate = await db.get(
            'SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id != ?',
            [emailCheck.value, req.session.userId]
        );
        if (duplicate) {
            return res.status(400).json({ error: 'Email is already registered to another account.', fieldErrors: { email: 'Email already in use.' } });
        }

        await db.run(
            'UPDATE users SET full_name = ?, email = ?, phone = ?, national_id_number = ?, age = ? WHERE id = ?',
            [
                nameCheck.value,
                emailCheck.value,
                phoneCheck.value,
                nidCheck.value || null,
                ageCheck.value ? Number(ageCheck.value) : null,
                req.session.userId
            ]
        );

        const updatedUser = await db.get('SELECT * FROM users WHERE id = ?', [req.session.userId]);
        if (updatedUser) {
            await db.syncUserToBlob(updatedUser).catch(() => { });
        }

        res.json({
            message: 'Profile updated successfully!',
            user: {
                id: updatedUser.id,
                username: updatedUser.username,
                email: updatedUser.email,
                role: updatedUser.role,
                full_name: updatedUser.full_name,
                phone: updatedUser.phone,
                national_id_number: updatedUser.national_id_number,
                age: updatedUser.age
            }
        });
    } catch (err) {
        console.error('Profile update error:', err);
        res.status(500).json({ error: 'Failed to update profile.' });
    }
});

module.exports = router;
