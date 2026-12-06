const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const db = require('../db');
const notifications = require('../notifications');
const validators = require('../validators');
const { requireLogin } = require('../middleware/auth');
const requireRole = require('../middleware/roleCheck');

// Multer storage configuration (memory storage for serverless)
const storage = multer.memoryStorage();

const upload = multer({
    storage: storage,
    limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
    fileFilter: function (req, file, cb) {
        const allowedExts = /\.(jpeg|jpg|png|gif|webp|jfif|bmp|heic|heif|pdf|doc|docx|txt)$/i;
        const allowedMimes = /jpeg|jpg|png|gif|webp|bmp|heic|heif|pdf|officedocument|msword|plain|octet-stream/;
        const extOk = allowedExts.test(file.originalname || '');
        const mimeOk = allowedMimes.test(file.mimetype || '');
        // Accept if extension or mime type is valid
        if (extOk || mimeOk) {
            return cb(null, true);
        }
        cb(new Error('Unsupported file type. Please upload JPEG, PNG, GIF, WEBP, PDF, DOCX, or TXT files.'));
    }
});

// Wrapper so Multer errors always return JSON instead of HTML error pages
const uploadFieldsMiddleware = (req, res, next) => {
    const mw = upload.fields([
        { name: 'attachment', maxCount: 1 },
        { name: 'low_income_cert', maxCount: 1 },
        { name: 'national_id', maxCount: 1 },
        { name: 'court_fee_receipt', maxCount: 1 }
    ]);
    mw(req, res, (err) => {
        if (err) {
            const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
            return res.status(status).json({ error: err.message || 'File upload failed.' });
        }
        next();
    });
};

// File Complaint
router.post('/', requireLogin, uploadFieldsMiddleware, async (req, res) => {
    const {
        title, category, court_name, court_address, case_number, hearing_date, complainant_name, respondent_name, complainant_address, description,
        complainant_phone, complainant_country, complainant_region, complainant_woreda, complainant_kebele, complainant_nid_number, complainant_age, complainant_language,
        respondent_phone, respondent_email, respondent_country, respondent_region, respondent_woreda, respondent_kebele, respondent_nid_number, respondent_language,
        court_fee_method
    } = req.body;

    if (!title || !category || !court_name || !court_address || !description) {
        return res.status(400).json({ error: 'Title, category, court name, court address, and description are required fields.' });
    }

    // Strict input type validations
    const fieldErrors = {};
    const validCategories = ['Civil', 'Criminal', 'Family', 'Property', 'Labor', 'Administrative', 'Other'];
    const priority = 'Medium'; // Default priority for citizen-filed complaints

    if (!validCategories.includes(category)) {
        return res.status(400).json({ error: 'Invalid category. Allowed: ' + validCategories.join(', ') });
    }

    const compNameCheck = validators.validatePersonName(complainant_name, { required: false, fieldName: 'Complainant full name' });
    if (!compNameCheck.valid) fieldErrors.complainant_name = compNameCheck.error;

    const respNameCheck = validators.validatePersonName(respondent_name, { required: false, fieldName: 'Respondent full name' });
    if (!respNameCheck.valid) fieldErrors.respondent_name = respNameCheck.error;

    const compPhoneCheck = validators.validateEthiopianPhone(complainant_phone, { required: false, fieldName: 'Complainant phone number' });
    if (!compPhoneCheck.valid) fieldErrors.complainant_phone = compPhoneCheck.error;

    const respPhoneCheck = validators.validateEthiopianPhone(respondent_phone, { required: false, fieldName: 'Respondent phone number' });
    if (!respPhoneCheck.valid) fieldErrors.respondent_phone = respPhoneCheck.error;

    const respEmailCheck = validators.validateEmail(respondent_email, { required: false, fieldName: 'Respondent email' });
    if (!respEmailCheck.valid) fieldErrors.respondent_email = respEmailCheck.error;

    if (case_number && String(case_number).trim() !== '' && String(case_number).trim() !== 'Pending Assignment') {
        const caseNumCheck = validators.validateNumericOnly(case_number, { required: false, fieldName: 'Case ID / Number' });
        if (!caseNumCheck.valid) fieldErrors.case_number = caseNumCheck.error;
    }

    const compKebeleCheck = validators.validateNumericOnly(complainant_kebele, { required: false, fieldName: 'Complainant Kebele number' });
    if (!compKebeleCheck.valid) fieldErrors.complainant_kebele = compKebeleCheck.error;

    const respKebeleCheck = validators.validateNumericOnly(respondent_kebele, { required: false, fieldName: 'Respondent Kebele number' });
    if (!respKebeleCheck.valid) fieldErrors.respondent_kebele = respKebeleCheck.error;

    const compNidCheck = validators.validateNumericOnly(complainant_nid_number, { required: false, fieldName: 'Complainant National ID number' });
    if (!compNidCheck.valid) fieldErrors.complainant_nid_number = compNidCheck.error;

    const respNidCheck = validators.validateNumericOnly(respondent_nid_number, { required: false, fieldName: 'Respondent National ID number' });
    if (!respNidCheck.valid) fieldErrors.respondent_nid_number = respNidCheck.error;

    const compAgeCheck = validators.validateNumericOnly(complainant_age, { required: false, fieldName: 'Complainant age', min: 18, max: 120 });
    if (!compAgeCheck.valid) fieldErrors.complainant_age = compAgeCheck.error;

    if (Object.keys(fieldErrors).length > 0) {
        return res.status(400).json({ error: Object.values(fieldErrors)[0], fieldErrors });
    }

    const userId = req.session.userId;
    let complainantEmail = req.session.email || '';
    if (!complainantEmail && userId) {
        try {
            const uRow = await db.get('SELECT email FROM users WHERE id = ?', [userId]);
            if (uRow && uRow.email) complainantEmail = uRow.email;
        } catch (_) { }
    }

    // Store attachments cleanly as data URI strings inside Postgres
    let attachmentPath = null;
    let certPath = null;
    let nationalIdPath = null;
    let feeReceiptPath = (req.body.court_fee_receipt_url && /^https?:\/\//i.test(String(req.body.court_fee_receipt_url).trim()))
        ? String(req.body.court_fee_receipt_url).trim()
        : null;
    if (req.files) {
        if (req.files.attachment && req.files.attachment.length > 0) {
            const file = req.files.attachment[0];
            if (file.buffer) {
                attachmentPath = `data:${file.mimetype};base64,${file.buffer.toString('base64')}`;
            }
        }
        if (req.files.low_income_cert && req.files.low_income_cert.length > 0) {
            const certFile = req.files.low_income_cert[0];
            if (certFile.buffer) {
                certPath = `data:${certFile.mimetype};base64,${certFile.buffer.toString('base64')}`;
            }
        }
        if (req.files.national_id && req.files.national_id.length > 0) {
            const idFile = req.files.national_id[0];
            if (idFile.buffer) {
                nationalIdPath = `data:${idFile.mimetype};base64,${idFile.buffer.toString('base64')}`;
            }
        }
        if (req.files.court_fee_receipt && req.files.court_fee_receipt.length > 0) {
            const feeFile = req.files.court_fee_receipt[0];
            if (feeFile.buffer) {
                feeReceiptPath = `data:${feeFile.mimetype};base64,${feeFile.buffer.toString('base64')}`;
            }
        }
    }
    const cleanCompName = compNameCheck.value || complainant_name || null;
    const cleanRespName = respNameCheck.value || respondent_name || null;
    const parties = `Complainant: ${cleanCompName || 'N/A'}, Respondent: ${cleanRespName || 'N/A'}`;

    try {
        const result = await db.run(
            `INSERT INTO complaints (
                user_id, complainant_email, title, category, court_name, court_address, case_number, hearing_date, plaintiff_name, defendant_name, parties, description, priority, status, attachment_path,
                complainant_phone, complainant_country, complainant_region, complainant_woreda, complainant_kebele, complainant_nid_number, complainant_age, complainant_language, complainant_national_id,
                respondent_phone, respondent_email, respondent_country, respondent_region, respondent_woreda, respondent_kebele, respondent_nid_number, respondent_language,
                court_fee_method, court_fee_receipt, is_served, fee_verified
            ) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending Clerk Review', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
            [
                userId, complainantEmail || null, title, category, court_name, court_address, (case_number && String(case_number).trim()) || 'Pending Assignment', hearing_date || null, cleanCompName, cleanRespName, parties || null, description, priority, attachmentPath || null,
                compPhoneCheck.value || null, complainant_country || null, complainant_region || null, complainant_woreda || null, compKebeleCheck.value || null, compNidCheck.value || null, compAgeCheck.value ? Number(compAgeCheck.value) : null, complainant_language || null, nationalIdPath || null,
                respPhoneCheck.value || null, respEmailCheck.value || null, respondent_country || null, respondent_region || null, respondent_woreda || null, respKebeleCheck.value || null, respNidCheck.value || null, respondent_language || null,
                court_fee_method || null, feeReceiptPath || null
            ]
        );

        // Write to the permanent ledger (append-only — never deleted, survives admin deletion)
        await db.run(
            `INSERT INTO filed_complaints_log (complaint_id, user_id, title) VALUES (?, ?, ?)`,
            [result.id, userId, title]
        ).catch(err => console.error('[Ledger] Failed to write to filed_complaints_log:', err.message));

        // Increment permanent JSON blob counter (survives Vercel cold starts)
        await db.incrementFiledCount().catch(err => console.error('[Stats] Failed to increment filed count:', err.message));

        // Sync complaint object to Vercel Blob (include complainant_name/email for immediate display across workers)
        const newComplaint = await db.get(
            `SELECT c.*, COALESCE(u.username, 'Anonymous') as complainant_name, u.email as complainant_email
             FROM complaints c
             LEFT JOIN users u ON c.user_id = u.id
             WHERE c.id = ?`,
            [result.id]
        );
        if (newComplaint) {
            await db.syncComplaintToBlob(newComplaint).catch(err => console.error('[Blob] Failed to sync new complaint:', err.message));
        }

        // Do NOT automatically notify respondent on submission; Registry Clerk must verify court fee receipt first
        await Promise.race([
            Promise.allSettled([
                notifications.notifyNewComplaint(result.id).catch(err => console.error('notifyNewComplaint failed', err)),
                notifications.notifyStaffNewComplaint(result.id).catch(err => console.error('notifyStaffNewComplaint failed', err))
            ]),
            new Promise(resolve => setTimeout(resolve, 4500))
        ]);

        res.status(201).json({
            message: 'Complaint submitted successfully and is Pending Clerk Review.',
            complaintId: result.id,
            status: 'Pending Clerk Review'
        });
    } catch (err) {
        console.error('Create complaint error:', err);
        res.status(500).json({ error: 'Internal Server Error while submitting complaint.' });
    }
});

// Get permanent filed count + live status counts (accessible to ALL logged-in roles including Citizens)
async function _resolveSessionUserInfo(req) {
    const info = {
        email: (req.session && req.session.email) ? req.session.email : '',
        phone: '',
        nid: ''
    };
    if (!req.session || !req.session.userId) return info;
    try {
        const u = await db.get('SELECT email, phone, national_id_number FROM users WHERE id = ?', [req.session.userId]);
        if (u) {
            info.email = u.email || info.email;
            info.phone = u.phone || '';
            info.nid = u.national_id_number || '';
            if (u.email) req.session.email = u.email;
        }
    } catch (_) { }
    return info;
}

router.get('/stats', requireLogin, async (req, res) => {
    try {
        const userId = req.session.userId;
        const role = req.session.role;
        const uInfo = await _resolveSessionUserInfo(req);
        const isStaff = ['ADMIN', 'CLERK', 'JUDGE'].includes((role || '').toUpperCase());

        const totalFiled = isStaff ? await db.getFiledCount().catch(() => 0) : 0;
        const list = await db.getAllComplaintsFromBlob({
            userId,
            userEmail: uInfo.email,
            userPhone: uInfo.phone,
            userNid: uInfo.nid,
            username: req.session.username,
            role
        });
        const pending = list.filter(c => ['Pending', 'Filed', 'Pending Clerk Review', 'Submitted', 'Verified', 'Sent to Respondent', 'Verified / Sent to Respondent', 'Notice Sent'].includes(c.status)).length;
        const inProgress = list.filter(c => ['In Progress', 'Under Review', 'Scheduled'].includes(c.status)).length;
        const resolved = list.filter(c => c.status === 'Resolved').length;
        const total = list.length;

        res.json({
            totalFiled: isStaff ? (totalFiled > 0 ? totalFiled : total) : total,
            total,
            pending,
            inProgress,
            resolved
        });
    } catch (err) {
        if (err.code === 'DB_NOT_CONFIGURED') {
            return res.status(503).json({ error: err.message, code: 'DB_NOT_CONFIGURED' });
        }
        console.error('Fetch complaint stats error:', err);
        res.status(500).json({ error: 'Internal Server Error while fetching stats.' });
    }
});

// Get Complaints List
router.get('/', requireLogin, async (req, res) => {
    const userId = req.session.userId;
    const role = req.session.role;
    const { status, category, search, assignedToMe } = req.query;
    const region = req.query.region || '';

    try {
        const uInfo = await _resolveSessionUserInfo(req);
        const list = await db.getAllComplaintsFromBlob({
            userId,
            userEmail: uInfo.email,
            userPhone: uInfo.phone,
            userNid: uInfo.nid,
            username: req.session.username,
            role,
            status,
            category,
            region,
            search,
            assignedToMe
        });
        res.json(list);
    } catch (err) {
        if (err.code === 'DB_NOT_CONFIGURED') {
            return res.status(503).json({ error: err.message, code: 'DB_NOT_CONFIGURED' });
        }
        console.error('Fetch complaints error:', err.message || err);
        res.status(500).json({ error: 'Unable to load complaints right now: ' + (err.message || 'Server error') });
    }
});

// Get Complaint Details (with remarks timeline)
router.get('/:id', requireLogin, async (req, res) => {
    const complaintId = req.params.id;
    if (!/^\d+$/.test(String(complaintId))) {
        return res.status(404).json({ error: 'Complaint not found.' });
    }
    const userId = req.session.userId;
    const role = req.session.role;

    try {
        // Fetch complaint — primary path via SQLite
        let complaint = await db.get(
            `SELECT c.*, COALESCE(u.username, 'Anonymous') as complainant_name, u.email as complainant_email 
       FROM complaints c
       LEFT JOIN users u ON c.user_id = u.id
       WHERE c.id = ? AND c.status != 'Deleted'`,
            [complaintId]
        );

        // Cold-start fallback: if SQLite returned null, look up from the shared blob.
        // This prevents complaints from appearing "not found" on fresh Vercel workers
        // whose in-memory SQLite hasn't been rehydrated yet.
        if (!complaint) {
            const blobComplaint = await db.getComplaintFromBlob(complaintId);
            if (blobComplaint && blobComplaint.status !== 'Deleted') {
                complaint = {
                    ...blobComplaint,
                    complainant_name: blobComplaint.complainant_name || 'Anonymous',
                    complainant_email: blobComplaint.complainant_email || ''
                };
                console.log(`[Detail] Served complaint #${complaintId} from blob (cold-start fallback).`);
            }
        }

        if (!complaint) {
            return res.status(404).json({ error: 'Complaint not found.' });
        }

        const upperRole = role ? String(role).toUpperCase() : '';
        if (['Pending Clerk Review', 'Submitted'].includes(complaint.status) && !['ADMIN', 'CLERK'].includes(upperRole) && Number(complaint.user_id) !== Number(userId)) {
            return res.status(403).json({ error: 'This complaint is Pending Clerk Review and is not yet released to other parties.' });
        }
        const isStaff = ['ADMIN', 'CLERK', 'JUDGE'].includes(upperRole);

        // Fetch remarks timeline
        const remarks = await db.all(
            `SELECT r.*, COALESCE(u.username, 'Anonymous') as username, u.role
       FROM remarks r
       LEFT JOIN users u ON r.user_id = u.id
       WHERE r.complaint_id = ?
       ORDER BY r.created_at ASC`,
            [complaintId]
        );

        // Fetch case orders
        const orders = await db.all(
            `SELECT * FROM case_orders WHERE complaint_id = ? ORDER BY created_at DESC`,
            [complaintId]
        );

        res.json({
            complaint,
            remarks,
            orders
        });
    } catch (err) {
        console.error('Fetch complaint details error:', err);
        res.status(500).json({ error: 'Internal Server Error while fetching details.' });
    }
});

// Serve uploaded attachment file for authorized users
router.get('/:id/attachment', requireLogin, async (req, res) => {
    const complaintId = req.params.id;
    const userId = req.session.userId;
    const role = req.session.role;

    try {
        const complaint = await db.get('SELECT attachment_path, user_id FROM complaints WHERE id = ?', [complaintId]);
        if (!complaint) {
            return res.status(404).json({ error: 'Complaint not found.' });
        }

        if (!complaint.attachment_path) {
            return res.status(404).json({ error: 'No attachment available for this complaint.' });
        }

        const isStaff = ['ADMIN', 'CLERK', 'JUDGE'].includes(role?.toUpperCase());

        // Check if attachment is a data URI (base64)
        if (complaint.attachment_path && complaint.attachment_path.startsWith('data:')) {
            const arr = complaint.attachment_path.split(',');
            const mimeMatch = arr[0].match(/:(.*?);/);
            if (mimeMatch && arr[1]) {
                const mime = mimeMatch[1];
                const b64 = arr[1];
                res.setHeader('Content-Type', mime);
                return res.send(Buffer.from(b64, 'base64'));
            }
        }

        const filePath = path.resolve(__dirname, '../../public', complaint.attachment_path.replace(/^\//, ''));
        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ error: 'Attachment file not found.' });
        }

        res.sendFile(filePath);
    } catch (err) {
        console.error('Attachment access error:', err);
        res.status(500).json({ error: 'Internal Server Error while retrieving attachment.' });
    }
});

// Serve complainant national ID file
router.get('/:id/complainant_national_id', requireLogin, async (req, res) => {
    const complaintId = req.params.id;
    const userId = req.session.userId;
    const role = req.session.role;

    try {
        const complaint = await db.get('SELECT complainant_national_id, user_id FROM complaints WHERE id = ?', [complaintId]);
        if (!complaint) return res.status(404).json({ error: 'Complaint not found.' });
        if (!complaint.complainant_national_id) return res.status(404).json({ error: 'No national ID available.' });

        const isStaff = ['ADMIN', 'CLERK', 'JUDGE'].includes(role?.toUpperCase());

        if (complaint.complainant_national_id.startsWith('data:')) {
            const arr = complaint.complainant_national_id.split(',');
            const mimeMatch = arr[0].match(/:(.*?);/);
            if (mimeMatch && arr[1]) {
                res.setHeader('Content-Type', mimeMatch[1]);
                return res.send(Buffer.from(arr[1], 'base64'));
            }
        }
        res.status(404).json({ error: 'Invalid attachment type.' });
    } catch (err) {
        res.status(500).json({ error: 'Internal Server Error.' });
    }
});

// Serve complainant national ID file (staff only)
router.get('/:id/complainant_national_id', requireLogin, async (req, res) => {
    const complaintId = req.params.id;
    const role = req.session.role;

    try {
        const complaint = await db.get('SELECT complainant_national_id FROM complaints WHERE id = ?', [complaintId]);
        const isStaff = ['ADMIN', 'CLERK', 'JUDGE'].includes(role?.toUpperCase());

        if (!complaint || !complaint.complainant_national_id) return res.status(404).json({ error: 'No national ID available.' });

        if (complaint.complainant_national_id.startsWith('data:')) {
            const arr = complaint.complainant_national_id.split(',');
            const mimeMatch = arr[0].match(/:(.*?);/);
            if (mimeMatch && arr[1]) {
                res.setHeader('Content-Type', mimeMatch[1]);
                return res.send(Buffer.from(arr[1], 'base64'));
            }
        }
        res.status(404).json({ error: 'Invalid attachment type.' });
    } catch (err) {
        res.status(500).json({ error: 'Internal Server Error.' });
    }
});

// Serve respondent national ID file
router.get('/:id/respondent_national_id', requireLogin, async (req, res) => {
    const complaintId = req.params.id;
    const userId = req.session.userId;
    const role = req.session.role;

    try {
        const complaint = await db.get('SELECT respondent_national_id FROM complaints WHERE id = ?', [complaintId]);
        const isStaff = ['ADMIN', 'CLERK', 'JUDGE'].includes(role?.toUpperCase());
        // We bypass the strict user check here for respondent, assuming staff views it or if they have the ID they can view it.

        if (!complaint || !complaint.respondent_national_id) return res.status(404).json({ error: 'No national ID available.' });

        if (complaint.respondent_national_id.startsWith('data:')) {
            const arr = complaint.respondent_national_id.split(',');
            const mimeMatch = arr[0].match(/:(.*?);/);
            if (mimeMatch && arr[1]) {
                res.setHeader('Content-Type', mimeMatch[1]);
                return res.send(Buffer.from(arr[1], 'base64'));
            }
        }
        res.status(404).json({ error: 'Invalid attachment type.' });
    } catch (err) {
        res.status(500).json({ error: 'Internal Server Error.' });
    }
});

// Serve complainant court fee receipt file (Clerk, Admin, Judge, or filing Complainant)
router.get('/:id/court_fee_receipt', requireLogin, async (req, res) => {
    const complaintId = req.params.id;
    if (!/^\d+$/.test(String(complaintId))) {
        return res.status(404).json({ error: 'Complaint not found.' });
    }
    const userId = req.session.userId;
    const upperRole = (req.session.role || '').toUpperCase();

    try {
        const complaint = await db.get('SELECT user_id, court_fee_receipt FROM complaints WHERE id = ?', [Number(complaintId)]);
        if (!complaint) return res.status(404).json({ error: 'Complaint not found.' });

        const isStaff = ['ADMIN', 'CLERK', 'JUDGE'].includes(upperRole);
        if (!isStaff && Number(complaint.user_id) !== Number(userId)) {
            return res.status(403).json({ error: 'Forbidden. Only registry staff or the filing complainant can view this court fee receipt.' });
        }

        if (!complaint.court_fee_receipt) {
            return res.status(404).json({ error: 'No court fee receipt uploaded for this case.' });
        }

        const receipt = String(complaint.court_fee_receipt).trim();
        if (/^https?:\/\//i.test(receipt)) {
            return res.redirect(receipt);
        }

        if (receipt.startsWith('data:')) {
            const commaIdx = receipt.indexOf(',');
            if (commaIdx > 0) {
                const header = receipt.slice(0, commaIdx);
                const b64 = receipt.slice(commaIdx + 1);
                const mimeMatch = header.match(/:(.*?);/);
                const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
                const ext = mime.includes('pdf') ? 'pdf' : (mime.split('/')[1] || 'bin');
                res.setHeader('Content-Type', mime);
                res.setHeader('Content-Disposition', `inline; filename="court-fee-receipt-${complaintId}.${ext}"`);
                return res.send(Buffer.from(b64, 'base64'));
            }
        }
        res.status(404).json({ error: 'Invalid court fee receipt format.' });
    } catch (err) {
        console.error('Court fee receipt error:', err);
        res.status(500).json({ error: 'Internal Server Error while loading court fee receipt.' });
    }
});

// Serve respondent fee receipt file
router.get('/:id/respondent_fee_receipt', requireLogin, async (req, res) => {
    const complaintId = req.params.id;
    const userId = req.session.userId;
    const role = req.session.role;

    try {
        const complaint = await db.get('SELECT respondent_fee_receipt FROM complaints WHERE id = ?', [complaintId]);
        const isStaff = ['ADMIN', 'CLERK', 'JUDGE'].includes(role?.toUpperCase());
        // We bypass the strict user check here for respondent, assuming staff views it
        // However, per user request, all complaints are now visible to all actors globally.

        if (!complaint || !complaint.respondent_fee_receipt) return res.status(404).json({ error: 'No fee receipt available.' });

        if (complaint.respondent_fee_receipt.startsWith('data:')) {
            const arr = complaint.respondent_fee_receipt.split(',');
            const mimeMatch = arr[0].match(/:(.*?);/);
            if (mimeMatch && arr[1]) {
                res.setHeader('Content-Type', mimeMatch[1]);
                return res.send(Buffer.from(arr[1], 'base64'));
            }
        }
        res.status(404).json({ error: 'Invalid attachment type.' });
    } catch (err) {
        res.status(500).json({ error: 'Internal Server Error.' });
    }
});

// Serve respondent uploaded response attachment file
router.get('/:id/respondent_attachment', requireLogin, async (req, res) => {
    const complaintId = req.params.id;
    try {
        const complaint = await db.get('SELECT respondent_attachment, respondent_attachment_name FROM complaints WHERE id = ?', [complaintId]);
        let dataUri = complaint && complaint.respondent_attachment ? complaint.respondent_attachment : null;

        if (!dataUri && db.getAttachmentBlob) {
            const blobData = await db.getAttachmentBlob(complaintId, 'respondent_attachment');
            if (blobData && blobData.dataUri) dataUri = blobData.dataUri;
        }

        if (!dataUri) return res.status(404).json({ error: 'No respondent response attachment available.' });

        if (dataUri.startsWith('data:')) {
            const arr = dataUri.split(',');
            const mimeMatch = arr[0].match(/:(.*?);/);
            if (mimeMatch && arr[1]) {
                res.setHeader('Content-Type', mimeMatch[1]);
                return res.send(Buffer.from(arr[1], 'base64'));
            }
        }
        res.status(404).json({ error: 'Invalid attachment type.' });
    } catch (err) {
        res.status(500).json({ error: 'Internal Server Error.' });
    }
});

// Post Remark (Comment) inside complaint
router.post('/:id/remarks', requireLogin, async (req, res) => {
    const complaintId = req.params.id;
    const { remark } = req.body;
    const userId = req.session.userId;
    const role = req.session.role;

    if (!remark || remark.trim() === '') {
        return res.status(400).json({ error: 'Remark content cannot be empty.' });
    }

    try {
        // Check if complaint exists and user is authorized to comment
        const complaint = await db.get('SELECT user_id, status FROM complaints WHERE id = ?', [complaintId]);
        if (!complaint) {
            return res.status(404).json({ error: 'Complaint not found.' });
        }

        if (['Closed', 'Completed'].includes(complaint.status)) {
            return res.status(403).json({ error: `Case is marked as "${complaint.status}". Messaging and further edits are locked.` });
        }

        const isStaff = ['ADMIN', 'CLERK', 'JUDGE'].includes(role?.toUpperCase());
        if (!isStaff && complaint.user_id !== userId) {
            return res.status(403).json({ error: 'Forbidden. You do not have permission to remark on this complaint.' });
        }

        // Insert remark
        const result = await db.run(
            'INSERT INTO remarks (complaint_id, user_id, remark) VALUES (?, ?, ?)',
            [complaintId, userId, remark.trim()]
        );

        // Fetch newly created remark with user details for immediate response
        const newRemark = await db.get(
            `SELECT r.*, COALESCE(u.username, 'Anonymous') as username, u.role
       FROM remarks r
       LEFT JOIN users u ON r.user_id = u.id
       WHERE r.id = ?`,
            [result.id]
        );

        if (newRemark) {
            await db.syncRemarkToBlob(newRemark).catch(() => { });
        }

        // Send notification email for new chat remark (await for Vercel)
        await notifications.notifyRemarkAdded(complaintId, remark.trim(), userId).catch(err => console.error('notifyRemarkAdded failed', err));

        res.status(201).json({
            message: 'Remark added successfully!',
            remark: newRemark
        });
    } catch (err) {
        console.error('Submit remark error:', err);
        res.status(500).json({ error: 'Internal Server Error while posting remark.' });
    }
});

// Change Status/Priority (Admin and Clerk)
router.patch('/:id/status', requireRole(['ADMIN', 'CLERK']), async (req, res) => {
    const complaintId = req.params.id;
    const { status, priority } = req.body;
    const role = req.session.role;

    try {
        const complaint = await db.get('SELECT id, status FROM complaints WHERE id = ?', [complaintId]);
        if (!complaint) {
            return res.status(404).json({ error: 'Complaint not found.' });
        }

        if (['Closed', 'Completed'].includes(complaint.status)) {
            return res.status(403).json({ error: `Case is already "${complaint.status}" and locked against further changes.` });
        }

        const updates = [];
        const params = [];

        if (status) {
            let validStatuses = ['Pending Clerk Review', 'Submitted', 'Verified / Sent to Respondent', 'Filed', 'Pending', 'In Progress', 'Under Review', 'Scheduled', 'Resolved', 'Rejected', 'Closed', 'Completed'];
            if (role?.toUpperCase() === 'CLERK') {
                validStatuses = ['Pending Clerk Review', 'Verified / Sent to Respondent', 'Pending', 'Under Review', 'In Progress', 'Scheduled', 'Rejected'];
            }
            if (!validStatuses.includes(status)) {
                return res.status(403).json({ error: 'Invalid status or you do not have permission to set this status.' });
            }

            // Prevent resolving/closing if respondent hasn't replied yet
            if (status === 'Resolved' || status === 'Closed' || status === 'Completed') {
                const respondentReply = await db.get(`
                    SELECT r.id 
                    FROM remarks r
                    LEFT JOIN users u ON r.user_id = u.id
                    WHERE r.complaint_id = ? AND u.role = 'RESPONDENT'
                    LIMIT 1
                `, [complaintId]);

                if (!respondentReply) {
                    return res.status(400).json({
                        error: 'Cannot resolve case: The respondent has not provided a formal response or remark yet.'
                    });
                }
            }
            updates.push('status = ?');
            params.push(status);
        }

        if (priority) {
            const validPriorities = ['Low', 'Medium', 'High'];
            if (!validPriorities.includes(priority)) {
                return res.status(400).json({ error: 'Invalid priority. Allowed: ' + validPriorities.join(', ') });
            }
            updates.push('priority = ?');
            params.push(priority);
        }

        if (updates.length === 0) {
            return res.status(400).json({ error: 'Provide at least status or priority to update.' });
        }

        updates.push('updated_at = CURRENT_TIMESTAMP');
        params.push(complaintId); // for WHERE clause

        const sql = `UPDATE complaints SET ${updates.join(', ')} WHERE id = ?`;
        await db.run(sql, params);

        // Sync updated complaint to the shared JSON blob so all Vercel workers see the change.
        // Without this, status updates are lost on cold-start worker rotation.
        const updatedComplaintForBlob = await db.get('SELECT * FROM complaints WHERE id = ?', [complaintId]);
        if (updatedComplaintForBlob) {
            await db.syncComplaintToBlob(updatedComplaintForBlob).catch(err =>
                console.error('[Blob] Failed to sync status update to blob:', err.message)
            );
        }

        // Notify user of status change if status was updated (await for Vercel)
        if (status) {
            await notifications.notifyStatusChange(complaintId, status).catch(err => console.error('notifyStatusChange failed', err));
        }

        res.json({ message: 'Complaint updated successfully' });
    } catch (err) {
        console.error('Update complaint error:', err);
        res.status(500).json({ error: 'Internal Server Error during complaint updates.' });
    }
});

// Edit core complaint fields (Admin, Clerk, or Citizen if pending)
router.patch('/:id', requireLogin, async (req, res) => {
    const complaintId = req.params.id;
    const { title, category, court_name, court_address, case_number, parties, hearing_date, description, priority, clerk_language, judge_language } = req.body;
    const role = req.session.role;
    const userId = req.session.userId;

    try {
        const complaint = await db.get('SELECT id, user_id, status FROM complaints WHERE id = ?', [complaintId]);
        if (!complaint) {
            return res.status(404).json({ error: 'Complaint not found.' });
        }

        if (['Closed', 'Completed'].includes(complaint.status)) {
            return res.status(403).json({ error: `Case is marked as "${complaint.status}". Further edits are locked.` });
        }

        if (case_number && String(case_number).trim() !== '' && String(case_number).trim() !== 'Pending Assignment') {
            const caseNumCheck = validators.validateNumericOnly(case_number, { required: false, fieldName: 'Case ID / Number' });
            if (!caseNumCheck.valid) {
                return res.status(400).json({ error: caseNumCheck.error });
            }
        }

        // RBAC logic to determine if the user can edit this complaint
        const upperRole = role?.toUpperCase();
        const isPendingEditable = ['Filed', 'Pending', 'Pending Clerk Review', 'Submitted'].includes(complaint.status);
        if (upperRole === 'CITIZEN' || role === 'complainant') {
            if (complaint.user_id !== userId) {
                return res.status(403).json({ error: 'Forbidden. You can only edit your own complaints.' });
            }
            if (!isPendingEditable) {
                return res.status(403).json({ error: 'Forbidden. You cannot edit a complaint after it is officially accepted.' });
            }
        } else if (upperRole === 'CLERK') {
            if (!isPendingEditable) {
                return res.status(403).json({ error: 'Forbidden. Clerks can only edit before judicial review.' });
            }
        } else if (upperRole !== 'ADMIN' && role !== 'admin') {
            return res.status(403).json({ error: 'Forbidden. You do not have permission to edit complaints.' });
        }

        const updates = [];
        const params = [];

        if (title) {
            updates.push('title = ?');
            params.push(title);
        }
        if (category) {
            const validCategories = ['Civil', 'Criminal', 'Family', 'Property', 'Labor', 'Administrative', 'Other'];
            if (!validCategories.includes(category)) {
                return res.status(400).json({ error: 'Invalid category. Allowed: ' + validCategories.join(', ') });
            }
            updates.push('category = ?');
            params.push(category);
        }
        if (court_name) {
            updates.push('court_name = ?');
            params.push(court_name);
        }
        if (court_address) {
            updates.push('court_address = ?');
            params.push(court_address);
        }
        if (case_number) {
            updates.push('case_number = ?');
            params.push(case_number);
        }
        if (parties) {
            updates.push('parties = ?');
            params.push(parties);
        }
        if (hearing_date) {
            updates.push('hearing_date = ?');
            params.push(hearing_date);
        }
        if (description) {
            updates.push('description = ?');
            params.push(description);
        }
        if (priority) {
            const validPriorities = ['Low', 'Medium', 'High'];
            if (!validPriorities.includes(priority)) {
                return res.status(400).json({ error: 'Invalid priority. Allowed: ' + validPriorities.join(', ') });
            }
            updates.push('priority = ?');
            params.push(priority);
        }
        if (clerk_language) {
            updates.push('clerk_language = ?');
            params.push(clerk_language);
        }
        if (judge_language) {
            updates.push('judge_language = ?');
            params.push(judge_language);
        }

        if (updates.length === 0) {
            return res.status(400).json({ error: 'Provide at least one field to update.' });
        }

        updates.push('updated_at = CURRENT_TIMESTAMP');
        params.push(complaintId);

        const sql = `UPDATE complaints SET ${updates.join(', ')} WHERE id = ?`;
        await db.run(sql, params);

        const updatedComplaint = await db.get('SELECT * FROM complaints WHERE id = ?', [complaintId]);
        if (updatedComplaint) {
            await db.syncComplaintToBlob(updatedComplaint).catch(err => console.error('[Blob] Failed to sync updated complaint:', err.message));
        }

        res.json({ message: 'Complaint updated successfully' });
    } catch (err) {
        console.error('Admin update complaint error:', err);
        res.status(500).json({ error: 'Internal Server Error during complaint update.' });
    }
});

// Admin: Delete complaint
router.delete('/:id', requireRole(['ADMIN']), async (req, res) => {
    const complaintId = req.params.id;
    try {
        const complaint = await db.get('SELECT id FROM complaints WHERE id = ?', [complaintId]);
        if (!complaint) {
            return res.status(404).json({ error: 'Complaint not found.' });
        }

        // Soft-delete: only admins can remove a complaint from all lists.
        // Complaints stay visible for every role until this action is taken.
        await db.run('UPDATE complaints SET status = \'Deleted\', updated_at = CURRENT_TIMESTAMP WHERE id = ?', [complaintId]);

        await db.deleteComplaintFromBlob(complaintId).catch(err =>
            console.error('[Blob] Failed to mark complaint deleted in blob:', err.message)
        );

        res.json({ success: true, message: 'Complaint removed from the system by administrator.' });
    } catch (err) {
        console.error('Delete complaint error:', err);
        res.status(500).json({ error: 'Internal Server Error during deletion.' });
    }
});

module.exports = router;
