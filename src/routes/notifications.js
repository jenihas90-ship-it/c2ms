const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireLogin } = require('../middleware/auth');

// Get notifications strictly scoped to the currently authenticated user ONLY
router.get('/', requireLogin, async (req, res) => {
    const userId = req.session.userId;

    try {
        const user = await db.get(
            'SELECT id, email, username, role, phone, national_id_number FROM users WHERE id = ?',
            [userId]
        );
        if (!user) return res.status(401).json({ error: 'User not found.' });

        const emailNorm = (user.email || '').trim().toLowerCase();
        const upperRole = (user.role || '').toUpperCase();

        const rows = await db.all(
            `SELECT n.*
             FROM in_app_notifications n
             WHERE (
               (? != '' AND LOWER(TRIM(COALESCE(n.recipient_email, ''))) = ?)
               OR (
                 (n.recipient_email IS NULL OR TRIM(n.recipient_email) = '')
                 AND (n.recipient_id = ? OR n.user_id = ?)
               )
             )
             ORDER BY n.created_at DESC
             LIMIT 50`,
            [emailNorm, emailNorm, user.id, user.id]
        );

        // Defense-in-depth: ensure non-staff users never see notifications for cases they are not a party to
        let filtered = rows || [];
        if (upperRole === 'RESPONDENT') {
            const matchedCases = await db.getAllComplaintsFromBlob({
                userId: user.id,
                userEmail: user.email,
                userPhone: user.phone,
                userNid: user.national_id_number,
                username: user.username,
                role: 'RESPONDENT'
            });
            const allowedIds = new Set(matchedCases.map(c => Number(c.id)));
            filtered = filtered.filter(n => !n.complaint_id || allowedIds.has(Number(n.complaint_id)));
        } else if (upperRole === 'CITIZEN' || upperRole === 'COMPLAINANT') {
            const matchedCases = await db.getAllComplaintsFromBlob({
                userId: user.id,
                userEmail: user.email,
                username: user.username,
                role: 'CITIZEN'
            });
            const allowedIds = new Set(matchedCases.map(c => Number(c.id)));
            filtered = filtered.filter(n => !n.complaint_id || allowedIds.has(Number(n.complaint_id)));
        }

        res.json(filtered.map(n => ({
            ...n,
            recipient_email: (n.recipient_email || emailNorm || '').trim().toLowerCase()
        })));
    } catch (err) {
        console.error('Fetch notifications error:', err);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

// Mark notification as read (only if owned by current user)
router.patch('/:id/read', requireLogin, async (req, res) => {
    const notifId = req.params.id;
    if (!/^\d+$/.test(String(notifId))) {
        return res.status(404).json({ error: 'Notification not found' });
    }
    const userId = req.session.userId;

    try {
        const user = await db.get('SELECT id, email FROM users WHERE id = ?', [userId]);
        if (!user) return res.status(401).json({ error: 'User not found.' });
        const emailNorm = (user.email || '').trim().toLowerCase();

        const notif = await db.get(
            `SELECT id FROM in_app_notifications
             WHERE id = ?
             AND (
               (? != '' AND LOWER(TRIM(COALESCE(recipient_email, ''))) = ?)
               OR (
                 (recipient_email IS NULL OR TRIM(recipient_email) = '')
                 AND (recipient_id = ? OR user_id = ?)
               )
             )`,
            [Number(notifId), emailNorm, emailNorm, user.id, user.id]
        );
        if (!notif) {
            return res.status(404).json({ error: 'Notification not found' });
        }

        await db.run('UPDATE in_app_notifications SET is_read = 1 WHERE id = ?', [Number(notifId)]);
        res.json({ message: 'Marked as read' });
    } catch (err) {
        console.error('Update notification error:', err);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

module.exports = router;
