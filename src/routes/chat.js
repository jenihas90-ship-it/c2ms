const express = require('express');
const router = express.Router();
const db = require('../db');
const { requireLogin } = require('../middleware/auth');

const STAFF_ROLES = ['ADMIN', 'CLERK', 'JUDGE'];

async function _resolveSessionUser(req) {
    const userId = req.session && req.session.userId;
    if (!userId) return null;
    return db.get(
        'SELECT id, username, full_name, email, role, phone, national_id_number FROM users WHERE id = ?',
        [userId]
    );
}

function _canAccessTicket(complaint, user) {
    if (!complaint || !user || complaint.status === 'Deleted') return false;
    const upperRole = String(user.role || '').toUpperCase().trim();
    const isUnverifiedPending = complaint.status === 'Pending Clerk Review' || complaint.status === 'Submitted';

    if (upperRole === 'ADMIN' || upperRole === 'CLERK') return true;
    if (upperRole === 'JUDGE') return !isUnverifiedPending;
    if (upperRole === 'RESPONDENT') {
        if (isUnverifiedPending || complaint.status === 'Rejected') return false;
        return db.isRespondentPartyMatch(complaint, {
            userId: user.id,
            userEmail: user.email,
            userPhone: user.phone,
            userNid: user.national_id_number,
            username: user.username
        });
    }

    // Citizen / Complainant: owns the filed case
    const uid = String(user.id || '');
    const emailNorm = String(user.email || '').trim().toLowerCase();
    const idMatch = Boolean(uid && (
        String(complaint.user_id || '') === uid ||
        String(complaint.complainant_id || '') === uid ||
        String(complaint.complainantId || '') === uid
    ));
    const compEmail = String(complaint.complainant_email || complaint.email || '').trim().toLowerCase();
    const emailMatch = Boolean(emailNorm && compEmail && compEmail === emailNorm);
    return idMatch || emailMatch;
}

function _formatRoleLabel(role) {
    const upper = String(role || '').toUpperCase().trim();
    const map = {
        ADMIN: 'Admin',
        CLERK: 'Registry Clerk',
        JUDGE: 'Judge',
        RESPONDENT: 'Respondent',
        CITIZEN: 'Citizen',
        COMPLAINANT: 'Citizen'
    };
    return map[upper] || role || 'Member';
}

// GET /api/chat/tickets
// Returns accessible tickets for the logged-in user along with latest chat message metadata
router.get('/tickets', requireLogin, async (req, res) => {
    try {
        const user = await _resolveSessionUser(req);
        if (!user) return res.status(401).json({ error: 'User not found.' });

        const upperRole = String(user.role || '').toUpperCase().trim();
        const cases = await db.getAllComplaintsFromBlob({
            userId: user.id,
            userEmail: user.email,
            userPhone: user.phone,
            userNid: user.national_id_number,
            username: user.username,
            role: upperRole
        });

        const accessible = (cases || []).filter(c => _canAccessTicket(c, user));
        if (accessible.length === 0) return res.json([]);

        const ids = accessible.map(c => Number(c.id)).filter(n => Number.isInteger(n) && n > 0);
        const placeholders = ids.map(() => '?').join(',');
        const recentMessages = await db.all(
            `SELECT complaint_id, sender_id, sender_name, sender_role, message, created_at
             FROM chat_messages
             WHERE complaint_id IN (${placeholders})
             ORDER BY created_at DESC, id DESC`,
            ids
        );

        const statsByCase = new Map();
        for (const msg of (recentMessages || [])) {
            const cid = Number(msg.complaint_id);
            const existing = statsByCase.get(cid);
            if (!existing) {
                statsByCase.set(cid, {
                    message_count: 1,
                    last_message: msg.message,
                    last_message_at: msg.created_at,
                    last_sender_id: Number(msg.sender_id),
                    last_sender_name: msg.sender_name,
                    last_sender_role: msg.sender_role
                });
            } else {
                existing.message_count += 1;
            }
        }

        const enriched = accessible.map(c => {
            const stats = statsByCase.get(Number(c.id));
            const lastSenderRole = stats ? String(stats.last_sender_role || '').toUpperCase() : '';
            const lastFromOther = Boolean(stats && Number(stats.last_sender_id) !== Number(user.id));
            const needsReply = STAFF_ROLES.includes(upperRole)
                ? Boolean(lastFromOther && !STAFF_ROLES.includes(lastSenderRole))
                : Boolean(lastFromOther && STAFF_ROLES.includes(lastSenderRole));

            return {
                id: c.id,
                title: c.title,
                category: c.category,
                status: c.status,
                priority: c.priority,
                case_number: c.case_number,
                complainant_name: c.complainant_name || 'Citizen',
                respondent_name: c.respondent_name || '',
                message_count: stats ? stats.message_count : 0,
                last_message: stats ? stats.last_message : null,
                last_message_at: stats ? stats.last_message_at : null,
                last_sender_name: stats ? stats.last_sender_name : null,
                last_sender_role: stats ? stats.last_sender_role : null,
                has_unread_indicator: lastFromOther,
                needs_reply: needsReply
            };
        });

        res.json(enriched);
    } catch (err) {
        if (err.code === 'DB_NOT_CONFIGURED') {
            return res.status(503).json({ error: err.message, code: 'DB_NOT_CONFIGURED' });
        }
        console.error('[Chat] GET /tickets error:', err);
        res.status(500).json({ error: 'Unable to load support tickets right now.' });
    }
});

// GET /api/chat/tickets/:id/messages
router.get('/tickets/:id/messages', requireLogin, async (req, res) => {
    const complaintId = req.params.id;
    if (!/^\d+$/.test(String(complaintId))) {
        return res.status(404).json({ error: 'Ticket not found.' });
    }

    try {
        const user = await _resolveSessionUser(req);
        if (!user) return res.status(401).json({ error: 'User not found.' });

        const complaint = await db.getComplaintFromBlob(complaintId);
        if (!complaint) return res.status(404).json({ error: 'Ticket not found.' });
        if (!_canAccessTicket(complaint, user)) {
            return res.status(403).json({ error: 'You do not have permission to view this ticket.' });
        }

        const messages = await db.all(
            `SELECT id, complaint_id, sender_id, sender_name, sender_role, message, created_at
             FROM chat_messages
             WHERE complaint_id = ?
             ORDER BY created_at ASC, id ASC`,
            [Number(complaintId)]
        );

        res.json({
            ticket: {
                id: complaint.id,
                title: complaint.title,
                status: complaint.status,
                priority: complaint.priority,
                category: complaint.category,
                case_number: complaint.case_number,
                complainant_name: complaint.complainant_name || 'Citizen',
                respondent_name: complaint.respondent_name || ''
            },
            messages: (messages || []).map(m => ({
                ...m,
                role_label: _formatRoleLabel(m.sender_role)
            }))
        });
    } catch (err) {
        console.error('[Chat] GET /messages error:', err);
        res.status(500).json({ error: 'Failed to load chat messages.' });
    }
});

// POST /api/chat/tickets/:id/messages
router.post('/tickets/:id/messages', requireLogin, async (req, res) => {
    const complaintId = req.params.id;
    if (!/^\d+$/.test(String(complaintId))) {
        return res.status(404).json({ error: 'Ticket not found.' });
    }

    const rawMessage = req.body && typeof req.body.message === 'string' ? req.body.message.trim() : '';
    if (!rawMessage) {
        return res.status(400).json({ error: 'Message content cannot be empty.' });
    }
    if (rawMessage.length > 4000) {
        return res.status(400).json({ error: 'Message exceeds maximum length (4000 characters).' });
    }

    try {
        const user = await _resolveSessionUser(req);
        if (!user) return res.status(401).json({ error: 'User not found.' });

        const complaint = await db.getComplaintFromBlob(complaintId);
        if (!complaint) return res.status(404).json({ error: 'Ticket not found.' });
        if (!_canAccessTicket(complaint, user)) {
            return res.status(403).json({ error: 'You do not have permission to send messages on this ticket.' });
        }

        const senderName = (user.full_name && user.full_name.trim()) || user.username || 'User';
        const senderRole = String(user.role || 'CITIZEN').toUpperCase().trim();

        const inserted = await db.run(
            `INSERT INTO chat_messages (complaint_id, sender_id, sender_name, sender_role, message)
             VALUES (?, ?, ?, ?, ?)`,
            [Number(complaintId), Number(user.id), senderName, senderRole, rawMessage]
        );

        const saved = await db.get(
            `SELECT id, complaint_id, sender_id, sender_name, sender_role, message, created_at
             FROM chat_messages
             WHERE id = ?`,
            [inserted.id]
        );

        res.status(201).json({
            message: 'Message sent successfully.',
            chatMessage: saved ? { ...saved, role_label: _formatRoleLabel(saved.sender_role) } : null
        });
    } catch (err) {
        console.error('[Chat] POST /messages error:', err);
        res.status(500).json({ error: 'Failed to send chat message.' });
    }
});

module.exports = router;
