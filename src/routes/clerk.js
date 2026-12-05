const express = require('express');
const router = express.Router();
const db = require('../db');
const requireRole = require('../middleware/roleCheck');
const notifications = require('../notifications');
const validators = require('../validators');

// POST /api/clerk/approve-send (and /serve alias)
// Registry Clerk verifies the court fee receipt, approves the case, marks "Verified / Sent to Respondent",
// and manually triggers official email/portal notification to the respondent.
async function handleApproveAndSend(req, res) {
    const { complaint_id } = req.body;
    if (!complaint_id) return res.status(400).json({ error: 'Complaint ID required.' });

    try {
        const existing = await db.get('SELECT id, user_id, title, case_number, status, court_fee_receipt, is_served FROM complaints WHERE id = ?', [complaint_id]);
        if (!existing) return res.status(404).json({ error: 'Complaint not found.' });
        if (['Closed', 'Completed'].includes(existing.status)) {
            return res.status(403).json({ error: `Case is "${existing.status}" and locked against modifications.` });
        }

        await db.run(
            `UPDATE complaints
             SET is_served = 1,
                 court_fee_paid = 1,
                 fee_verified = 1,
                 fee_rejection_reason = NULL,
                 status = 'Verified / Sent to Respondent',
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            [complaint_id]
        );

        // Manually dispatch official court notice email (+ portal link) to respondent
        let respondentNotified = false;
        try {
            respondentNotified = await notifications.notifyRespondentOfComplaint(complaint_id);
        } catch (notifErr) {
            console.error('[ApproveSend] notifyRespondent failed:', notifErr.message || notifErr);
        }

        // Notify complainant and judges that the case has passed clerk review
        try {
            const caseRef = existing.case_number || '#' + existing.id;
            await notifications.createInAppNotification(
                existing.user_id,
                `✅ Your court fee receipt for Case ${caseRef} ("${existing.title}") was verified by the Registry Clerk. Official notice has been sent to the Respondent.`,
                existing.id
            );
            const judges = await db.all("SELECT id FROM users WHERE LOWER(role) = 'judge'");
            for (const j of judges) {
                await notifications.createInAppNotification(
                    j.id,
                    `⚖️ Case ${caseRef} ("${existing.title}") verified by Clerk and sent to Respondent — ready for judicial docket.`,
                    existing.id
                );
            }
        } catch (notifyErr) {
            console.warn('[ApproveSend] Secondary notifications failed:', notifyErr.message);
        }

        res.json({
            message: 'Court fee verified & official notice emailed to Respondent.',
            status: 'Verified / Sent to Respondent',
            respondentNotified: Boolean(respondentNotified)
        });
    } catch (err) {
        console.error('Approve & send complaint error:', err);
        res.status(500).json({ error: 'Failed to verify fee and send notice.' });
    }
}

router.post('/approve-send', requireRole(['CLERK', 'ADMIN']), handleApproveAndSend);
router.post('/serve', requireRole(['CLERK', 'ADMIN']), handleApproveAndSend);

// POST /api/clerk/reject-receipt
// Registry Clerk rejects an invalid fee receipt and requests a valid receipt from complainant WITHOUT notifying respondent.
router.post('/reject-receipt', requireRole(['CLERK', 'ADMIN']), async (req, res) => {
    const { complaint_id, reason } = req.body;
    if (!complaint_id) return res.status(400).json({ error: 'Complaint ID required.' });
    const cleanReason = (reason && String(reason).trim()) || 'Invalid or unreadable court fee receipt. Please submit a valid payment receipt.';

    try {
        const existing = await db.get(
            'SELECT c.id, c.user_id, c.title, c.case_number, c.status, COALESCE(NULLIF(c.complainant_email, \'\'), u.email) AS complainant_email FROM complaints c LEFT JOIN users u ON c.user_id = u.id WHERE c.id = ?',
            [complaint_id]
        );
        if (!existing) return res.status(404).json({ error: 'Complaint not found.' });
        if (['Closed', 'Completed'].includes(existing.status)) {
            return res.status(403).json({ error: `Case is "${existing.status}" and locked against modifications.` });
        }

        await db.run(
            `UPDATE complaints
             SET fee_verified = 0,
                 court_fee_paid = 0,
                 fee_rejection_reason = ?,
                 status = 'Rejected',
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            [cleanReason, complaint_id]
        );

        const caseRef = existing.case_number || '#' + existing.id;
        await notifications.createInAppNotification(
            existing.user_id,
            `❌ Court Fee Receipt Rejected for Case ${caseRef} ("${existing.title}"): ${cleanReason}`,
            existing.id
        );
        if (existing.complainant_email) {
            await notifications.sendMail({
                to: existing.complainant_email,
                subject: `Action Required: Court Fee Receipt Rejected — Case ${caseRef}`,
                text: `Your court fee receipt for complaint "${existing.title}" (${caseRef}) could not be verified.\n\nReason: ${cleanReason}\n\nPlease re-submit with a valid court fee receipt. No notice has been sent to the respondent.`
            }).catch(() => { });
        }

        res.json({
            message: 'Fee receipt rejected and complainant notified to submit a valid receipt.',
            status: 'Rejected'
        });
    } catch (err) {
        console.error('Reject receipt error:', err);
        res.status(500).json({ error: 'Failed to reject fee receipt.' });
    }
});

// POST /api/clerk/verify
// Clerk verifies filings and can update status or assignments
router.post('/verify', requireRole(['CLERK']), async (req, res) => {
    const { complaint_id, status, assigned_judge, priority, court_fee_required, court_fee_amount, court_fee_paid, court_fee_receipt } = req.body;
    if (!complaint_id) {
        return res.status(400).json({ error: 'Complaint ID is required' });
    }
    try {
        const existing = await db.get('SELECT id, status FROM complaints WHERE id = ?', [complaint_id]);
        if (!existing) return res.status(404).json({ error: 'Complaint not found.' });
        if (['Closed', 'Completed'].includes(existing.status)) {
            return res.status(403).json({ error: `Case is "${existing.status}" and locked against modifications.` });
        }

        const updates = [];
        const params = [];
        if (status) { updates.push('status = ?'); params.push(status); }
        if (assigned_judge !== undefined) {
            updates.push('assigned_judge = ?');
            params.push(assigned_judge);
            updates.push('assignment_status = ?');
            params.push(assigned_judge ? 'Assigned to Judge' : 'Unassigned');
        }
        if (priority) { updates.push('priority = ?'); params.push(priority); }
        if (court_fee_required !== undefined) { updates.push('court_fee_required = ?'); params.push(court_fee_required ? 1 : 0); }
        if (court_fee_amount !== undefined) { updates.push('court_fee_amount = ?'); params.push(parseFloat(court_fee_amount) || 0); }
        if (court_fee_paid !== undefined) { updates.push('court_fee_paid = ?'); params.push(court_fee_paid ? 1 : 0); }
        if (court_fee_receipt !== undefined) { updates.push('court_fee_receipt = ?'); params.push(court_fee_receipt); }

        if (updates.length > 0) {
            params.push(complaint_id);
            await db.run(
                `UPDATE complaints SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
                params
            );

            // Sync clerk-verified fields to Vercel Blob so they persist across cold starts.
            // Without this sync, judge assignments, priority changes and court fee updates
            // would be lost the moment this Vercel worker shuts down.
            const updatedComplaint = await db.get('SELECT * FROM complaints WHERE id = ?', [complaint_id]);
            if (updatedComplaint) {
                await db.syncComplaintToBlob(updatedComplaint).catch(err =>
                    console.error('[Verify] Failed to sync verified complaint to blob:', err.message)
                );
            }
        }
        res.json({ message: 'Complaint updated successfully.' });
    } catch (err) {
        console.error('Verify error:', err);
        res.status(500).json({ error: 'Failed to verify filing.' });
    }
});

// POST /api/clerk/schedule
router.post('/schedule', requireRole(['CLERK', 'JUDGE']), async (req, res) => {
    const { complaint_id, session_number, judge_name, session_date, session_time, courtroom, hearing_type } = req.body;
    if (!complaint_id || !session_date || !hearing_type) {
        return res.status(400).json({ error: 'Missing required scheduling fields.' });
    }
    if (judge_name) {
        const nameCheck = validators.validatePersonName(judge_name, { required: false, fieldName: 'Judge name' });
        if (!nameCheck.valid) return res.status(400).json({ error: nameCheck.error });
    }
    try {
        const existing = await db.get('SELECT id, status FROM complaints WHERE id = ?', [complaint_id]);
        if (!existing) return res.status(404).json({ error: 'Complaint not found.' });
        if (['Closed', 'Completed'].includes(existing.status)) {
            return res.status(403).json({ error: `Case is "${existing.status}" and locked against scheduling.` });
        }

        const result = await db.run(
            `INSERT INTO court_sessions (complaint_id, session_number, judge_name, session_date, session_time, courtroom, hearing_type) 
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [complaint_id, session_number || 1, judge_name || '', session_date, session_time || '', courtroom || '', hearing_type]
        );
        const createdSession = await db.get('SELECT * FROM court_sessions WHERE id = ?', [result.id]);
        if (createdSession) {
            await db.syncSessionToBlob(createdSession).catch(() => { });
        }

        // Notify respondent of the newly scheduled hearing via Gmail/Telegram/in-app
        try {
            await notifications.notifySessionScheduled(complaint_id, { judge_name, session_date, session_time, courtroom, hearing_type });
        } catch (notifErr) {
            console.error('[Schedule] notifySessionScheduled failed:', notifErr.message || notifErr);
        }

        res.status(201).json({ message: 'Hearing scheduled successfully.', id: result.id });
    } catch (err) {
        console.error('Schedule error:', err);
        res.status(500).json({ error: 'Failed to schedule hearing.' });
    }
});

module.exports = router;
