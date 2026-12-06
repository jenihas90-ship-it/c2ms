const express = require('express');
const router = express.Router();
const db = require('../db');
const multer = require('multer');
const requireRole = require('../middleware/roleCheck');
const validators = require('../validators');
const notifications = require('../notifications');

const storage = multer.memoryStorage();
const upload = multer({
    storage: storage,
    limits: { fileSize: 10 * 1024 * 1024 } // 10MB limit
});

// Middleware: only RESPONDENT role allowed
const requireRespondent = requireRole(['RESPONDENT']);

/**
 * Normalise phone for comparison — treat 09XXXXXXXX and +2519XXXXXXXX as equal.
 */
function normalizePhone(phone) {
    if (!phone) return '';
    const p = String(phone).trim().replace(/\s+/g, '');
    if (p.startsWith('+251')) return '0' + p.slice(4);
    if (p.startsWith('251') && p.length > 9) return '0' + p.slice(3);
    return p;
}

function toIntlPhone(phone) {
    const local = normalizePhone(phone);
    if (local && (local.startsWith('09') || local.startsWith('07'))) {
        return '+251' + local.slice(1);
    }
    return local;
}

function isRespondentMatched(complaint, user) {
    if (!complaint || !user) return false;
    return db.isRespondentPartyMatch(complaint, {
        userId: user.id,
        userEmail: user.email,
        userPhone: user.phone,
        userNid: user.national_id_number,
        username: user.username
    });
}

/**
 * GET /api/respondent/cases
 * Returns all complaints where the logged-in respondent's email, phone, or ID matches.
 */
router.get('/cases', requireRespondent, async (req, res) => {
    try {
        const user = await db.get('SELECT id, email, username, phone, national_id_number FROM users WHERE id = ?', [req.session.userId]);
        if (!user) return res.status(404).json({ error: 'User not found.' });

        // Fetch verified complaints matching this respondent (by email, normalized 10-digit phone, ID, or user ID)
        const allCases = await db.getAllComplaintsFromBlob({
            userId: user.id,
            userEmail: user.email,
            userPhone: user.phone,
            userNid: user.national_id_number,
            username: user.username,
            role: 'RESPONDENT'
        });
        const matched = (allCases || []).filter(c =>
            c.status !== 'Deleted' &&
            !['Pending Clerk Review', 'Submitted', 'Rejected'].includes(c.status) &&
            isRespondentMatched(c, user)
        );

        res.json({ cases: matched, respondentEmail: user.email });
    } catch (err) {
        console.error('Respondent cases error:', err);
        res.status(500).json({ error: 'Failed to fetch respondent cases.' });
    }
});

/**
 * GET /api/respondent/case/:id
 * Returns full details + remarks for a specific case the respondent is named in.
 */
router.get('/case/:id', requireRespondent, async (req, res) => {
    const complaintId = req.params.id;
    try {
        const user = await db.get('SELECT id, email, username, phone, national_id_number FROM users WHERE id = ?', [req.session.userId]);
        if (!user) return res.status(404).json({ error: 'User not found.' });

        let complaint = await db.get(
            `SELECT c.*, COALESCE(u.username, 'Complainant') as complainant_username, u.email as complainant_email
             FROM complaints c
             LEFT JOIN users u ON c.user_id = u.id
             WHERE c.id = ?
             AND c.status != 'Deleted'`,
            [complaintId]
        );

        if (!complaint && db.getComplaintFromBlob) {
            const blobComp = await db.getComplaintFromBlob(complaintId);
            if (blobComp && blobComp.status !== 'Deleted') {
                complaint = blobComp;
            }
        }

        if (!complaint) return res.status(404).json({ error: 'Case not found.' });
        if (['Pending Clerk Review', 'Submitted'].includes(complaint.status)) {
            return res.status(403).json({ error: 'This case is still pending Registry Clerk verification.' });
        }

        if (!isRespondentMatched(complaint, user)) {
            return res.status(403).json({ error: 'You are not the named respondent on this case.' });
        }

        // Remarks / chat for this case
        const remarks = await db.all(
            `SELECT r.*, COALESCE(u.username, 'User') as username, COALESCE(u.role, 'SYSTEM') as role
             FROM remarks r
             LEFT JOIN users u ON r.user_id = u.id
             WHERE r.complaint_id = ?
             ORDER BY r.created_at ASC`,
            [complaintId]
        );

        // Court sessions / hearings
        const sessions = await db.all(
            `SELECT * FROM court_sessions WHERE complaint_id = ? ORDER BY session_date ASC`,
            [complaintId]
        );

        // Case orders / judgments
        const orders = await db.all(
            `SELECT * FROM case_orders WHERE complaint_id = ? ORDER BY created_at DESC`,
            [complaintId]
        );

        // SMS / court logs sent for this case
        const smsLogs = await db.all(
            `SELECT * FROM sms_logs WHERE complaint_id = ? ORDER BY created_at DESC`,
            [complaintId]
        ).catch(() => []);

        const isLocked = ['Resolved', 'Closed', 'Completed', 'Rejected'].includes(complaint.status);

        res.json({ complaint, remarks, sessions, orders, smsLogs, isLocked });
    } catch (err) {
        console.error('Respondent case detail error:', err);
        res.status(500).json({ error: 'Failed to fetch case details.' });
    }
});

/**
 * POST /api/respondent/case/:id/respond
 * Allow respondent to submit an official response (with optional file attachment) directly to the assigned judge.
 */
router.post(
    '/case/:id/respond',
    requireRespondent,
    upload.fields([
        { name: 'national_id', maxCount: 1 },
        { name: 'court_fee_receipt', maxCount: 1 },
        { name: 'response_attachment', maxCount: 1 }
    ]),
    async (req, res) => {
        const complaintId = req.params.id;
        const { remark } = req.body;

        if (!remark || remark.trim() === '') {
            return res.status(400).json({ error: 'Response cannot be empty.' });
        }

        try {
            const user = await db.get('SELECT id, email, username, phone, national_id_number FROM users WHERE id = ?', [req.session.userId]);
            if (!user) return res.status(404).json({ error: 'User not found.' });

            let complaint = await db.get('SELECT * FROM complaints WHERE id = ?', [complaintId]);
            if (!complaint && db.getComplaintFromBlob) {
                complaint = await db.getComplaintFromBlob(complaintId);
            }
            if (!complaint || complaint.status === 'Deleted') return res.status(404).json({ error: 'Case not found.' });

            if (['Resolved', 'Closed', 'Completed', 'Rejected'].includes(complaint.status)) {
                return res.status(403).json({ error: `Case is marked as "${complaint.status}". Response submission is disabled.` });
            }

            if (!isRespondentMatched(complaint, user)) {
                return res.status(403).json({ error: 'You are not the named respondent on this case.' });
            }

            let finalRemark = remark.trim();
            if (!finalRemark.startsWith('[FORMAL RESPONSE]')) {
                finalRemark = `[FORMAL RESPONSE]\n${finalRemark}`;
            }

            let nationalIdPath = null;
            if (req.files && req.files.national_id && req.files.national_id.length > 0) {
                const idFile = req.files.national_id[0];
                if (idFile.buffer) {
                    nationalIdPath = `data:${idFile.mimetype};base64,${idFile.buffer.toString('base64')}`;
                }
            }

            let feeReceiptPath = null;
            if (req.files && req.files.court_fee_receipt && req.files.court_fee_receipt.length > 0) {
                const feeFile = req.files.court_fee_receipt[0];
                if (feeFile.buffer) {
                    feeReceiptPath = `data:${feeFile.mimetype};base64,${feeFile.buffer.toString('base64')}`;
                }
            }

            let responseAttachmentPath = null;
            let responseAttachmentName = null;
            if (req.files && req.files.response_attachment && req.files.response_attachment.length > 0) {
                const attFile = req.files.response_attachment[0];
                if (attFile.buffer) {
                    responseAttachmentPath = `data:${attFile.mimetype};base64,${attFile.buffer.toString('base64')}`;
                    responseAttachmentName = attFile.originalname || 'respondent_attachment';
                    finalRemark += `\n[Attachment: ${responseAttachmentName}]`;
                }
            }

            const result = await db.run(
                'INSERT INTO remarks (complaint_id, user_id, remark) VALUES (?, ?, ?)',
                [complaintId, req.session.userId, finalRemark]
            );

            const updates = [];
            const params = [];
            if (nationalIdPath) { updates.push('respondent_national_id = ?'); params.push(nationalIdPath); }
            if (feeReceiptPath) { updates.push('respondent_fee_receipt = ?'); params.push(feeReceiptPath); }
            if (responseAttachmentPath) {
                updates.push('respondent_attachment = ?');
                params.push(responseAttachmentPath);
                updates.push('respondent_attachment_name = ?');
                params.push(responseAttachmentName);
                if (db.saveAttachmentBlob) {
                    await db.saveAttachmentBlob(complaintId, 'respondent_attachment', responseAttachmentPath, responseAttachmentName).catch(() => { });
                }
            }

            updates.push('formal_response = ?');
            params.push(finalRemark);
            updates.push('respondent_user_id = ?');
            params.push(user.id);
            updates.push('updated_at = CURRENT_TIMESTAMP');

            await db.run(`UPDATE complaints SET ${updates.join(', ')} WHERE id = ?`, [...params, complaintId]);
            const updatedComplaint = await db.get('SELECT * FROM complaints WHERE id = ?', [complaintId]);
            if (updatedComplaint) {
                await db.syncComplaintToBlob(updatedComplaint).catch(err => console.error('Failed to sync complaint to blob:', err));
            }

            const newRemark = await db.get(
                `SELECT r.*, COALESCE(u.username, 'Respondent') as username, COALESCE(u.role, 'RESPONDENT') as role FROM remarks r LEFT JOIN users u ON r.user_id = u.id WHERE r.id = ?`,
                [result.id]
            );
            if (newRemark && db.syncRemarkToBlob) {
                await db.syncRemarkToBlob(newRemark).catch(() => { });
            }

            // Await notification email/in-app to Judge, Staff, and Complainant
            try {
                await notifications.notifyRemarkAdded(complaintId, remark.trim(), req.session.userId);
            } catch (notifErr) {
                console.error('notifyRemarkAdded failed:', notifErr.message || notifErr);
            }

            res.status(201).json({
                message: 'Official response submitted to the assigned judge.',
                remark: newRemark,
                attachmentName: responseAttachmentName
            });
        } catch (err) {
            console.error('Respondent respond error:', err);
            res.status(500).json({ error: 'Failed to submit response.' });
        }
    }
);

/**
 * GET /api/respondent/profile
 * Get respondent profile info.
 */
router.get('/profile', requireRespondent, async (req, res) => {
    try {
        const user = await db.get(
            'SELECT id, username, email, role, full_name, phone, national_id_number, age, created_at FROM users WHERE id = ?',
            [req.session.userId]
        );
        if (!user) return res.status(404).json({ error: 'User not found.' });
        res.json(user);
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch profile.' });
    }
});

/**
 * PUT /api/respondent/profile
 * Update respondent profile info with strict validation.
 */
router.put('/profile', requireRespondent, async (req, res) => {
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
        console.error('Respondent profile update error:', err);
        res.status(500).json({ error: 'Failed to update profile.' });
    }
});

/**
 * GET /api/respondent/notifications
 * Returns all in-app notifications, SMS/judge logs, and served-complaint notices for this respondent.
 */
router.get('/notifications', requireRespondent, async (req, res) => {
    try {
        const user = await db.get('SELECT id, email, username, phone, national_id_number FROM users WHERE id = ?', [req.session.userId]);
        if (!user) return res.status(404).json({ error: 'User not found.' });

        const allCases = await db.getAllComplaintsFromBlob({
            userId: user.id,
            userEmail: user.email,
            userPhone: user.phone,
            userNid: user.national_id_number,
            username: user.username,
            role: 'RESPONDENT'
        });
        const cases = (allCases || []).filter(c =>
            c.status !== 'Deleted' &&
            !['Pending Clerk Review', 'Submitted', 'Rejected'].includes(c.status) &&
            isRespondentMatched(c, user)
        );
        const matchedCaseIds = new Set(cases.map(c => Number(c.id)));
        const emailNorm = (user.email || '').trim().toLowerCase();

        const rawInApp = await db.all(
            `SELECT * FROM in_app_notifications
             WHERE (
               (? != '' AND LOWER(TRIM(COALESCE(recipient_email, ''))) = ?)
               OR (
                 (recipient_email IS NULL OR TRIM(recipient_email) = '')
                 AND (recipient_id = ? OR user_id = ?)
               )
             )
             ORDER BY created_at DESC
             LIMIT 50`,
            [emailNorm, emailNorm, user.id, user.id]
        ).catch(() => []);

        const inAppNotifications = (rawInApp || [])
            .filter(n => !n.complaint_id || matchedCaseIds.has(Number(n.complaint_id)))
            .map(n => ({
                ...n,
                recipient_email: (n.recipient_email || emailNorm || '').trim().toLowerCase()
            }));

        if (cases.length === 0) {
            return res.json({ notifications: [], servedNotices: [], inAppNotifications });
        }

        const caseIds = cases.map(c => Number(c.id));
        const placeholders = caseIds.map(() => '?').join(',');
        const rawSmsLogs = await db.all(
            `SELECT s.*, c.title as case_title, c.case_number, c.respondent_email
             FROM sms_logs s
             INNER JOIN complaints c ON s.complaint_id = c.id
             WHERE s.complaint_id IN (${placeholders})
             ORDER BY s.created_at DESC`,
            caseIds
        ).catch(() => []);
        const userPhoneNorm = db.normalizePhone10(user.phone || user.username || '');
        const smsLogs = (rawSmsLogs || []).filter(s => {
            if (!matchedCaseIds.has(Number(s.complaint_id))) return false;
            const rec = (s.recipient_phone || '').trim();
            if (!rec) return true;
            if (rec.includes('@')) return !emailNorm || rec.toLowerCase() === emailNorm;
            const recPhone = db.normalizePhone10(rec);
            return !userPhoneNorm || !recPhone || recPhone === userPhoneNorm;
        });

        const servedNotices = cases.map(c => ({
            type: 'served',
            complaint_id: c.id,
            case_title: c.title,
            case_number: c.case_number,
            court_name: c.court_name,
            message: `You have been named as a respondent in case "${c.title}" (${c.case_number && c.case_number !== 'Pending Assignment' ? c.case_number : '#' + c.id}) at ${c.court_name || 'the court'}.`,
            created_at: c.created_at || null
        }));

        res.json({ notifications: smsLogs, servedNotices, inAppNotifications });
    } catch (err) {
        console.error('Respondent notifications error:', err);
        res.status(500).json({ error: 'Failed to fetch notifications.' });
    }
});

module.exports = router;

