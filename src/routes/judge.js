const express = require('express');
const router = express.Router();
const db = require('../db');
const requireRole = require('../middleware/roleCheck');
const notifications = require('../notifications');
const sms = require('../sms');
const validators = require('../validators');

// GET /api/judge/calendar
router.get('/calendar', requireRole(['JUDGE']), async (req, res) => {
    try {
        const sessions = await db.all(`
            SELECT cs.*, c.title, c.case_number 
            FROM court_sessions cs
            JOIN complaints c ON cs.complaint_id = c.id
            ORDER BY cs.session_date ASC, cs.session_time ASC
        `);
        res.json(sessions);
    } catch (err) {
        console.error('Judge calendar error:', err);
        res.status(500).json({ error: 'Failed to fetch calendar.' });
    }
});

// GET /api/judge/sms-preview
// Returns an AI-generated SMS preview for the judge to review before issuing judgment.
// Query params: complaint_id, order_type, order_details
router.get('/sms-preview', requireRole(['JUDGE']), async (req, res) => {
    const { complaint_id, order_type, order_details } = req.query;

    if (!complaint_id || !order_type || !order_details) {
        return res.status(400).json({ error: 'complaint_id, order_type, and order_details are required.' });
    }

    try {
        const complaint = await db.get('SELECT * FROM complaints WHERE id = ?', [complaint_id]);
        if (!complaint) {
            return res.status(404).json({ error: 'Complaint not found.' });
        }

        if (!complaint.respondent_phone) {
            return res.json({
                sms: null,
                phone: null,
                note: 'No respondent phone number is on file for this complaint. SMS will be skipped.'
            });
        }

        // Generate AI SMS content (Gemini or fallback template)
        const messageText = await sms.generateSmsContent(complaint, order_details, order_type);

        res.json({
            sms: messageText,
            phone: complaint.respondent_phone,
            respondent: complaint.defendant_name || 'Respondent',
            aiGenerated: !!process.env.GEMINI_API_KEY
        });
    } catch (err) {
        console.error('SMS preview error:', err);
        res.status(500).json({ error: 'Failed to generate SMS preview.' });
    }
});

// POST /api/judge/adjudicate
router.post('/adjudicate', requireRole(['JUDGE']), async (req, res) => {
    const { complaint_id, order_type, order_details, compensation_amount, status, custom_sms_text } = req.body;
    if (!complaint_id || !order_type || !order_details) {
        return res.status(400).json({ error: 'Missing required fields' });
    }

    if (compensation_amount !== undefined && compensation_amount !== null && String(compensation_amount).trim() !== '') {
        const amtCheck = validators.validateNumericOnly(compensation_amount, { required: false, fieldName: 'Compensation amount', min: 0 });
        if (!amtCheck.valid) {
            return res.status(400).json({ error: amtCheck.error });
        }
    }

    try {
        const complaint = await db.get('SELECT * FROM complaints WHERE id = ?', [complaint_id]);
        if (!complaint) {
            return res.status(404).json({ error: 'Case not found.' });
        }
        if (['Closed', 'Completed'].includes(complaint.status)) {
            return res.status(403).json({ error: `Case is already "${complaint.status}". Further edits and orders are locked.` });
        }

        const judgeName = req.session.username;
        const orderDate = new Date().toISOString().split('T')[0];
        const safeOrderType = order_type === 'Interim Order' ? 'Interim' : order_type;
        const compAmountNum = (compensation_amount !== undefined && String(compensation_amount).trim() !== '') ? Number(compensation_amount) : 0;

        const orderRes = await db.run(
            `INSERT INTO case_orders (complaint_id, order_date, order_type, judge_name, order_details, compensation_amount) 
             VALUES (?, ?, ?, ?, ?, ?)`,
            [complaint_id, orderDate, safeOrderType, judgeName, order_details, compAmountNum]
        );
        const createdOrder = await db.get('SELECT * FROM case_orders WHERE id = ?', [orderRes.id]);
        if (createdOrder && db.syncOrderToBlob) {
            await db.syncOrderToBlob(createdOrder).catch(() => { });
        }

        const validJudgeStatuses = ['Pending', 'In Progress', 'Under Review', 'Scheduled', 'Judgment Awaited', 'Resolved', 'Closed', 'Completed'];
        if (status && validJudgeStatuses.includes(status)) {
            await db.run(`UPDATE complaints SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [status, complaint_id]);

            // Sync the updated status to Vercel Blob so it persists across cold starts.
            const updatedComplaint = await db.get('SELECT * FROM complaints WHERE id = ?', [complaint_id]);
            if (updatedComplaint) {
                await db.syncComplaintToBlob(updatedComplaint).catch(err =>
                    console.error('[Adjudicate] Failed to sync complaint status to blob:', err.message)
                );
            }
        }

        // Add a system remark for the timeline and sync to blob
        const remarkRes = await db.run(
            `INSERT INTO remarks (complaint_id, user_id, remark) VALUES (?, ?, ?)`,
            [complaint_id, req.session.userId, `[System Notice] Judgment / Order Issued (${safeOrderType}):\n${order_details}${compAmountNum > 0 ? `\nCompensation Amount: ${compAmountNum} ETB` : ''}`]
        );
        const createdRemark = await db.get('SELECT * FROM remarks WHERE id = ?', [remarkRes.id]);
        if (createdRemark && db.syncRemarkToBlob) {
            await db.syncRemarkToBlob(createdRemark).catch(() => { });
        }

        // Await AI-generated SMS & notifications to both Respondent and Complainant
        try {
            const smsResult = await notifications.notifyRespondentJudgmentSms(complaint_id, order_details, safeOrderType, custom_sms_text);
            if (smsResult && smsResult.success) {
                console.log(`[AI SMS] Judgment SMS dispatched to ${smsResult.phone || 'respondent'}`);
            } else if (smsResult) {
                console.log('[AI SMS] SMS skipped:', smsResult.error);
            }
        } catch (smsErr) {
            console.error('[AI SMS] Dispatch failed:', smsErr.message || smsErr);
        }

        res.json({ message: 'Judgment/Order saved successfully. Notifications dispatched to parties.' });
    } catch (err) {
        console.error('Adjudicate error:', err);
        res.status(500).json({ error: 'Failed to save order: ' + err.message });
    }
});

// POST /api/judge/case/:id/notify
// Judge sends ongoing updates, hearing dates, interim rulings, or messages to Complainant & Respondent
router.post('/case/:id/notify', requireRole(['JUDGE']), async (req, res) => {
    const complaintId = req.params.id;
    const { recipient_target, recipientTarget, target: rawTarget, update_type, subject, message, hearing_date, hearing_time, courtroom } = req.body;

    if (!message || String(message).trim() === '') {
        return res.status(400).json({ error: 'Notification message cannot be empty.' });
    }

    const rawRecipientChoice = recipient_target !== undefined ? recipient_target : (recipientTarget !== undefined ? recipientTarget : rawTarget);
    const allowedTargets = ['both', 'complainant', 'respondent'];
    const target = allowedTargets.includes(String(rawRecipientChoice || '').trim().toLowerCase())
        ? String(rawRecipientChoice).trim().toLowerCase()
        : 'both';
    const cleanType = (update_type || 'Case Update').trim();

    try {
        const complaint = await db.get('SELECT * FROM complaints WHERE id = ?', [complaintId]);
        if (!complaint) {
            return res.status(404).json({ error: 'Case not found.' });
        }

        if (['Closed', 'Completed'].includes(complaint.status)) {
            return res.status(403).json({
                error: `This case is marked as "${complaint.status}". Further updates and notifications are locked.`
            });
        }

        const judgeName = req.session.username;
        const recipientLabel = target === 'both' ? 'Complainant & Respondent' : (target === 'complainant' ? 'Complainant' : 'Respondent');
        const remarkText = `[Judicial ${cleanType} → ${recipientLabel}]${subject ? ` ${subject}:` : ''}\n${message.trim()}${hearing_date ? `\n📅 Hearing Date: ${hearing_date}${hearing_time ? ` at ${hearing_time}` : ''}${courtroom ? ` (${courtroom})` : ''}` : ''}`;

        const remarkRes = await db.run(
            `INSERT INTO remarks (complaint_id, user_id, remark) VALUES (?, ?, ?)`,
            [complaintId, req.session.userId, remarkText]
        );
        const createdRemark = await db.get(
            `SELECT r.*, COALESCE(u.username, 'Judge') as username, u.role FROM remarks r LEFT JOIN users u ON r.user_id = u.id WHERE r.id = ?`,
            [remarkRes.id]
        );
        if (createdRemark && db.syncRemarkToBlob) {
            await db.syncRemarkToBlob(createdRemark).catch(() => { });
        }

        // If a hearing date is supplied, also record it on the case & court_sessions
        if (hearing_date && String(hearing_date).trim() !== '') {
            const sessRes = await db.run(
                `INSERT INTO court_sessions (complaint_id, session_number, judge_name, session_date, session_time, courtroom, hearing_type, notes)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [complaintId, 1, judgeName, hearing_date, hearing_time || '', courtroom || '', 'Substantive', message.trim()]
            );
            const createdSess = await db.get('SELECT * FROM court_sessions WHERE id = ?', [sessRes.id]);
            if (createdSess && db.syncSessionToBlob) {
                await db.syncSessionToBlob(createdSess).catch(() => { });
            }

            const nextStatus = ['Filed', 'Pending', 'Under Review'].includes(complaint.status) ? 'Scheduled' : complaint.status;
            await db.run(
                `UPDATE complaints SET hearing_date = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
                [hearing_date, nextStatus, complaintId]
            );
            const updatedComp = await db.get('SELECT * FROM complaints WHERE id = ?', [complaintId]);
            if (updatedComp) {
                await db.syncComplaintToBlob(updatedComp).catch(() => { });
            }
        }

        // Dispatch In-App + Email notifications simultaneously (or individually)
        const notifRes = await notifications.notifyJudgeCaseUpdate(complaintId, {
            judgeName,
            recipientTarget: target,
            updateType: cleanType,
            subject: subject || '',
            message: message.trim(),
            hearingDate: hearing_date || null,
            hearingTime: hearing_time || null,
            courtroom: courtroom || null
        });

        res.status(201).json({
            message: `Notification sent to ${recipientLabel} (in-app & email).`,
            remark: createdRemark,
            delivery: notifRes
        });
    } catch (err) {
        console.error('Judge notify error:', err);
        res.status(500).json({ error: 'Failed to send case notification: ' + err.message });
    }
});

// PATCH /api/judge/case/:id/status
// Judge explicitly updates case status (including Closed / Completed which locks the case)
router.patch('/case/:id/status', requireRole(['JUDGE']), async (req, res) => {
    const complaintId = req.params.id;
    const { status } = req.body;
    const allowedStatuses = ['Under Review', 'In Progress', 'Scheduled', 'Judgment Awaited', 'Resolved', 'Completed', 'Closed'];

    if (!status || !allowedStatuses.includes(status)) {
        return res.status(400).json({ error: 'Invalid status. Allowed: ' + allowedStatuses.join(', ') });
    }

    try {
        const complaint = await db.get('SELECT * FROM complaints WHERE id = ?', [complaintId]);
        if (!complaint) {
            return res.status(404).json({ error: 'Case not found.' });
        }

        if (['Closed', 'Completed'].includes(complaint.status)) {
            return res.status(403).json({
                error: `This case is already marked as "${complaint.status}" and is permanently locked against further updates.`
            });
        }

        await db.run(
            `UPDATE complaints SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
            [status, complaintId]
        );

        const updatedComplaint = await db.get('SELECT * FROM complaints WHERE id = ?', [complaintId]);
        if (updatedComplaint) {
            await db.syncComplaintToBlob(updatedComplaint).catch(() => { });
        }

        const lockNote = ['Closed', 'Completed'].includes(status)
            ? ` Case thread and notifications are now locked.`
            : '';
        const remarkRes = await db.run(
            `INSERT INTO remarks (complaint_id, user_id, remark) VALUES (?, ?, ?)`,
            [complaintId, req.session.userId, `[Judicial Status Update] Judge ${req.session.username} updated case status to "${status}".${lockNote}`]
        );
        const createdRemark = await db.get('SELECT * FROM remarks WHERE id = ?', [remarkRes.id]);
        if (createdRemark && db.syncRemarkToBlob) {
            await db.syncRemarkToBlob(createdRemark).catch(() => { });
        }

        await notifications.notifyStatusChange(complaintId, status).catch(() => { });

        res.json({ message: `Case status updated to "${status}".${lockNote}` });
    } catch (err) {
        console.error('Judge status update error:', err);
        res.status(500).json({ error: 'Failed to update case status: ' + err.message });
    }
});

// GET /api/judge/notes/:complaint_id
router.get('/notes/:complaint_id', requireRole(['JUDGE']), async (req, res) => {
    try {
        const notes = await db.all(
            `SELECT * FROM case_notes WHERE complaint_id = ? ORDER BY created_at DESC`,
            [req.params.complaint_id]
        );
        res.json(notes);
    } catch (err) {
        console.error('Get notes error:', err);
        res.status(500).json({ error: 'Failed to fetch notes.' });
    }
});

// POST /api/judge/notes
router.post('/notes', requireRole(['JUDGE']), async (req, res) => {
    const { complaint_id, note_text } = req.body;
    if (!complaint_id || !note_text) {
        return res.status(400).json({ error: 'Missing fields' });
    }
    try {
        const result = await db.run(
            `INSERT INTO case_notes (complaint_id, author_id, note_text) VALUES (?, ?, ?)`,
            [complaint_id, req.session.userId, note_text]
        );
        res.status(201).json({ message: 'Note added', id: result.id });
    } catch (err) {
        console.error('Post notes error:', err);
        res.status(500).json({ error: 'Failed to save note.' });
    }
});

module.exports = router;
