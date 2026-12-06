const nodemailer = require('nodemailer');
const db = require('./db');
const sms = require('./sms');
const telegram = require('./telegram');

/**
 * Normalizes a phone number to E.164 format (+251...) for consistent Telegram lookup.
 * Handles formats: 09..., 07..., 251..., +251...
 */
function normalizePhone(phone) {
  if (!phone) return phone;
  let p = String(phone).trim().replace(/\s+/g, '').replace(/-/g, '');
  if (p.startsWith('09') || p.startsWith('07')) return '+251' + p.substring(1);
  if (p.startsWith('251') && !p.startsWith('+')) return '+' + p;
  if (!p.startsWith('+')) return '+' + p;
  return p;
}

// Gmail SMTP config from environment variables (with fallback to verified credentials)
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.gmail.com';
const SMTP_PORT = Number(process.env.SMTP_PORT || 465);
const SMTP_USER = process.env.SMTP_USER || 'jenihas90@gmail.com';
const SMTP_PASS = process.env.SMTP_PASS || 'ecvxgburwmijcywa';
const FROM_EMAIL = process.env.FROM_EMAIL || SMTP_USER || 'jenihas90@gmail.com';

// Base and Respondent portal URL — points to the live Vercel deployment
const BASE_URL = process.env.APP_URL || process.env.BASE_URL || 'https://c2ms.vercel.app';
const PORTAL_URL = `${BASE_URL}/respondent.html`;

// Detect placeholder / unconfigured credentials so we don't attempt a real SMTP connection
const PLACEHOLDER_PATTERNS = ['your-gmail', 'your-app-password', 'example.com', 'placeholder'];
function isPlaceholder(val) {
  if (!val) return true;
  const v = val.toLowerCase();
  return PLACEHOLDER_PATTERNS.some(p => v.includes(p));
}

let transporter = null;
function getTransporter() {
  if (transporter) return transporter;
  const user = process.env.SMTP_USER || 'jenihas90@gmail.com';
  const pass = process.env.SMTP_PASS || 'ecvxgburwmijcywa';
  const host = process.env.SMTP_HOST || 'smtp.gmail.com';
  const port = Number(process.env.SMTP_PORT || 465);
  if (user && pass && !isPlaceholder(user) && !isPlaceholder(pass)) {
    transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass },
      connectionTimeout: 4000,
      greetingTimeout: 4000,
      socketTimeout: 5000
    });
    console.log(`[Email] Gmail transporter initialized for ${user}`);
  }
  return transporter;
}

async function sendMail({ to, subject, text, html }) {
  const t = getTransporter();
  if (!t) {
    console.warn('[Email] Skipping email send (transporter not configured):', subject, 'to', to);
    return false;
  }
  if (!to || typeof to !== 'string' || !to.includes('@')) {
    console.warn('[Email] Skipping email send (invalid recipient address):', to);
    return false;
  }
  const from = process.env.FROM_EMAIL || process.env.SMTP_USER || 'jenihas90@gmail.com';
  try {
    const info = await t.sendMail({ from, to: to.trim(), subject, text, html });
    console.log(`[Email] ✅ Email sent: "${subject}" to ${to} (Message ID: ${info.messageId})`);
    return info;
  } catch (err) {
    console.error(`[Email] ❌ Failed to send email to ${to}:`, err && err.message ? err.message : err);
    return false;
  }
}

/**
 * Attempts to send a message via Telegram if the phone number is linked.
 * Returns true if sent, false otherwise.
 */
async function sendViaTelegramIfLinked(phone, text) {
  if (!phone) return false;
  // Always normalize before lookup so format mismatches (0911... vs +251911...) don't break delivery
  const normalizedPhone = normalizePhone(phone);
  try {
    const chatId = await db.getTelegramChatIdByPhone(normalizedPhone);
    if (!chatId) {
      console.log(`[Telegram] No linked chatId for ${normalizedPhone} (original: ${phone})`);
      return false;
    }
    await telegram.sendMessage(chatId, text);
    console.log(`[Telegram] ✅ Message dispatched to chatId ${chatId} (phone: ${normalizedPhone})`);
    return true;
  } catch (err) {
    console.warn(`[Telegram] ❌ sendViaTelegramIfLinked failed for ${normalizedPhone}:`, err.message);
    return false;
  }
}

async function notifyNewComplaint(complaintId) {
  try {
    const c = await db.get('SELECT c.*, COALESCE(u.username, \'Anonymous\') as username, u.email FROM complaints c LEFT JOIN users u ON c.user_id = u.id WHERE c.id = ?', [complaintId]);
    if (!c) return;

    // Notify admins (all admin users)
    const admins = await db.all("SELECT email, username FROM users WHERE LOWER(role) = 'admin'");
    const subject = `New Complaint Filed: #${c.id} - ${c.title}`;
    const text = `A new complaint was filed by ${c.username} (${c.email}).\n\nTitle: ${c.title}\nCategory: ${c.category}\nPriority: ${c.priority}\n\nView in dashboard: ${BASE_URL}/dashboard.html`;

    for (const a of admins) {
      await sendMail({ to: a.email, subject, text });
    }

    // Acknowledge complainant
    await sendMail({
      to: c.email,
      subject: `Your complaint #${c.id} has been received (Pending Clerk Review)`,
      text: `We received your complaint titled "${c.title}". Status: Pending Clerk Review.\n\nA Registry Clerk will verify your filing and court fee receipt before official notice is sent to the respondent.`
    });
  } catch (err) {
    console.error('notifyNewComplaint error:', err);
  }
}

/**
 * Creates persistent in-app notifications for ALL Clerk, Judge, and Admin users
 * when a new complaint is filed. These notifications appear in the staff dashboard
 * notification panel and stay visible until dismissed, ensuring staff never miss
 * a newly filed complaint regardless of Vercel worker isolation.
 */
async function createInAppNotification(userId, message, complaintId = null, recipientEmail = null) {
  if ((!userId && !recipientEmail) || !message) return null;
  try {
    let cleanEmail = recipientEmail ? String(recipientEmail).trim().toLowerCase() : '';
    const cleanUserId = userId ? Number(userId) : null;
    if (!cleanEmail && cleanUserId) {
      const u = await db.get('SELECT email FROM users WHERE id = ?', [cleanUserId]).catch(() => null);
      if (u && u.email) cleanEmail = String(u.email).trim().toLowerCase();
    }
    const res = await db.run(
      `INSERT INTO in_app_notifications (user_id, recipient_id, recipient_email, message, complaint_id) VALUES (?, ?, ?, ?, ?)`,
      [cleanUserId, cleanUserId, cleanEmail || null, message, complaintId ? Number(complaintId) : null]
    );
    return res.id;
  } catch (e) {
    console.warn(`[InAppNotify] Could not insert notification for user #${userId || cleanEmail}:`, e.message);
    return null;
  }
}

async function findRespondentUsersForCase(c) {
  if (!c) return [];
  try {
    const respondents = await db.all(
      "SELECT id, username, email, phone, national_id_number, role FROM users WHERE LOWER(role) = 'respondent'"
    );
    return (respondents || []).filter(u => db.isRespondentPartyMatch(c, {
      userId: u.id,
      userEmail: u.email,
      userPhone: u.phone,
      userNid: u.national_id_number,
      username: u.username
    }));
  } catch (e) {
    return [];
  }
}

async function notifyStaffNewComplaint(complaintId) {
  try {
    const c = await db.get('SELECT * FROM complaints WHERE id = ?', [complaintId]);
    if (!c) return;

    const staffUsers = await db.all(
      "SELECT id, role FROM users WHERE LOWER(role) IN ('admin', 'clerk')"
    );

    const msg = `📋 New complaint #${c.case_number || c.id} ("Pending Clerk Review"): "${c.title}" (${c.category}). Please inspect the court fee receipt before serving notice.`;

    for (const staff of staffUsers) {
      await createInAppNotification(staff.id, msg, c.id);
    }
    console.log(`[StaffNotify] In-app notifications sent to ${staffUsers.length} staff for complaint #${complaintId}`);
  } catch (err) {
    console.error('[StaffNotify] notifyStaffNewComplaint error:', err.message || err);
  }
}

async function notifyStatusChange(complaintId, newStatus) {
  try {
    const c = await db.get('SELECT c.*, COALESCE(u.username, \'Anonymous\') as username, u.email FROM complaints c LEFT JOIN users u ON c.user_id = u.id WHERE c.id = ?', [complaintId]);
    if (!c) return;
    const caseRef = c.case_number || '#' + c.id;
    const subject = `Complaint ${caseRef} status updated: ${newStatus}`;
    const text = `The status of your complaint titled '${c.title}' has been updated to: ${newStatus}.\n\nView details: ${BASE_URL}/dashboard.html`;

    const tasks = [];
    // Notify complainant (in-app + email)
    await createInAppNotification(c.user_id, `⚖️ Case ${caseRef} ("${c.title}") status changed to: ${newStatus}`, c.id);
    if (c.email) tasks.push(sendMail({ to: c.email, subject, text }));

    // Never notify respondent if case is rejected at clerk review or still pending clerk review
    const isBeforeServe = ['Pending Clerk Review', 'Submitted', 'Rejected'].includes(newStatus) && !c.is_served;
    if (!isBeforeServe) {
      // Notify respondent (in-app + email)
      const respUsers = await findRespondentUsersForCase(c);
      for (const ru of respUsers) {
        await createInAppNotification(ru.id, `⚖️ Case ${caseRef} ("${c.title}") status changed to: ${newStatus}`, c.id, ru.email);
      }
    }
    if (!isBeforeServe && c.respondent_email) {
      tasks.push(sendMail({
        to: c.respondent_email,
        subject: `⚖️ Case ${caseRef} Status Update: ${newStatus}`,
        text: `Dear ${c.defendant_name || 'Respondent'},\n\nThe status of case "${c.title}" (${caseRef}) has been updated to: ${newStatus}.\n\nLogin to the Respondent Portal to view details:\n${PORTAL_URL}`,
        html: `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;border:1px solid #ddd;border-radius:8px;overflow:hidden"><div style="background:#1a3c5e;color:#fff;padding:18px 22px"><h2 style="margin:0;font-size:18px">⚖️ Case Status Update</h2></div><div style="padding:22px"><p>Dear <strong>${c.defendant_name || 'Respondent'}</strong>,</p><p>The status of case <strong>"${c.title}"</strong> (${caseRef}) has been updated to: <strong>${newStatus}</strong>.</p><p style="text-align:center;margin:20px 0"><a href="${PORTAL_URL}" target="_blank" style="display:inline-block;background:#1a3c5e;color:#fff;padding:12px 26px;border-radius:6px;text-decoration:none;font-weight:bold">🔐 Login to Respondent Portal</a></p></div></div>`
      }));
    }

    // Notify admins for critical changes
    if (['Resolved', 'Rejected', 'Closed', 'Completed'].includes(newStatus)) {
      const admins = await db.all("SELECT email FROM users WHERE LOWER(role) = 'admin'");
      for (const a of admins) {
        if (a.email) tasks.push(sendMail({ to: a.email, subject: `Complaint #${c.id} is now ${newStatus}`, text: `Complaint '${c.title}' changed to ${newStatus}.` }));
      }
    }

    if (tasks.length > 0) {
      await Promise.race([Promise.allSettled(tasks), new Promise(r => setTimeout(r, 4000))]);
    }
  } catch (err) {
    console.error('notifyStatusChange error:', err);
  }
}

async function notifyRemarkAdded(complaintId, remark, authorId) {
  try {
    const c = await db.get('SELECT c.*, COALESCE(u.username, \'Anonymous\') as username, u.email FROM complaints c LEFT JOIN users u ON c.user_id = u.id WHERE c.id = ?', [complaintId]);
    if (!c) return;

    const author = await db.get('SELECT id, username, email, role FROM users WHERE id = ?', [authorId]);
    if (!author) return;

    const subject = `New message on complaint #${c.id}: ${c.title}`;
    const excerpt = remark.length > 200 ? remark.slice(0, 197) + '...' : remark;
    const linkText = `${BASE_URL}/dashboard.html`;
    const tasks = [];

    const upperRole = author.role ? author.role.toUpperCase() : '';
    if (upperRole === 'ADMIN' || upperRole === 'CLERK' || upperRole === 'JUDGE') {
      const text = `A staff member (${author.username}) has posted a new message on your complaint #${c.id}.\n\nMessage: ${excerpt}\n\nView the conversation: ${linkText}`;
      await createInAppNotification(c.user_id, `💬 New message from ${author.role} (${author.username}) on Case #${c.case_number || c.id}: ${excerpt}`, c.id);
      if (c.email) tasks.push(sendMail({ to: c.email, subject, text }));

      const respUsers = await findRespondentUsersForCase(c);
      for (const ru of respUsers) {
        await createInAppNotification(ru.id, `💬 New message from ${author.role} (${author.username}) on Case #${c.case_number || c.id}: ${excerpt}`, c.id, ru.email);
      }
      if (c.respondent_email) {
        const respText = `A staff member (${author.username}) has posted a new message on the case where you are named as respondent (${c.title}).\n\nLogin to the respondent portal to view:\n${PORTAL_URL}`;
        tasks.push(sendMail({ to: c.respondent_email, subject, text: respText }));
      }

      const respondentPhone = c.respondent_phone ? normalizePhone(c.respondent_phone) : null;
      if (respondentPhone) {
        const tgText = `⚖️ Court Update — Case #${c.case_number || c.id}\n\nA staff member (${author.username}) has posted a new message on your case. Check your email or login to the respondent portal for details.`;
        tasks.push(sendViaTelegramIfLinked(respondentPhone, tgText));
      }
    } else if (upperRole === 'RESPONDENT') {
      const text = `The respondent (${author.username}) has added a new message to complaint #${c.id}.\n\nMessage: ${excerpt}\n\nReview the conversation: ${linkText}`;
      await createInAppNotification(c.user_id, `💬 Respondent replied on Case #${c.case_number || c.id}: ${excerpt}`, c.id);
      if (c.email) tasks.push(sendMail({ to: c.email, subject, text }));

      const staff = await db.all("SELECT id, email FROM users WHERE role IN ('ADMIN', 'CLERK', 'admin', 'clerk', 'JUDGE', 'judge')");
      for (const a of staff) {
        await createInAppNotification(a.id, `📩 Official response from Respondent (${author.username}) on case #${c.case_number || c.id}`, c.id);
        if (a.email) tasks.push(sendMail({ to: a.email, subject, text }));
      }
    } else {
      const text = `The complainant (${author.username}) has added a new message to complaint #${c.id}.\n\nMessage: ${excerpt}\n\nReview the conversation: ${linkText}`;
      const staff = await db.all("SELECT id, email FROM users WHERE role IN ('ADMIN', 'CLERK', 'JUDGE', 'admin', 'clerk', 'judge')");
      for (const a of staff) {
        await createInAppNotification(a.id, `💬 Complainant message on Case #${c.case_number || c.id}: ${excerpt}`, c.id);
        if (a.email) tasks.push(sendMail({ to: a.email, subject, text }));
      }

      const respUsers = await findRespondentUsersForCase(c);
      for (const ru of respUsers) {
        await createInAppNotification(ru.id, `💬 Complainant message on Case #${c.case_number || c.id}: ${excerpt}`, c.id, ru.email);
      }
      if (c.respondent_email) {
        const respText = `The complainant (${author.username}) has posted a new message on the case where you are named as respondent (${c.title}).\n\nLogin to the respondent portal to view:\n${PORTAL_URL}`;
        tasks.push(sendMail({ to: c.respondent_email, subject, text: respText }));
      }
    }

    if (tasks.length > 0) {
      await Promise.race([Promise.allSettled(tasks), new Promise(r => setTimeout(r, 4000))]);
    }
  } catch (err) {
    console.error('notifyRemarkAdded error:', err);
  }
}

async function notifyRespondentOfComplaint(complaintId) {
  try {
    let c = await db.get('SELECT * FROM complaints WHERE id = ?', [complaintId]);
    if (!c && db.getComplaintFromBlob) {
      c = await db.getComplaintFromBlob(complaintId);
    }
    if (!c) {
      console.warn(`[Notify] Complaint #${complaintId} not found`);
      return false;
    }

    const caseRef = c.case_number && c.case_number !== 'Pending Assignment' ? c.case_number : '#' + c.id;
    const courtName = c.court_name || 'the relevant court';
    const respondentEmail = c.respondent_email ? String(c.respondent_email).trim().toLowerCase() : null;
    const respondentName = c.defendant_name || c.respondent_name || 'Respondent';

    // Persist targeted in-app notification strictly scoped to this case's respondent
    try {
      const noticeMsg = `⚖️ Official Court Notice: Case ${caseRef} ("${c.title}") at ${courtName} has been verified by the Registry Clerk and served to you.`;
      const respUsers = await findRespondentUsersForCase(c);
      if (respUsers.length > 0) {
        for (const ru of respUsers) {
          await createInAppNotification(ru.id, noticeMsg, c.id, (ru.email || respondentEmail || '').trim().toLowerCase());
        }
        // Link respondent_user_id on complaint if not already set
        if (!c.respondent_user_id && respUsers.length === 1) {
          await db.run('UPDATE complaints SET respondent_user_id = ? WHERE id = ? AND respondent_user_id IS NULL', [respUsers[0].id, c.id]).catch(() => { });
        }
      } else if (respondentEmail) {
        await createInAppNotification(null, noticeMsg, c.id, respondentEmail);
      }
    } catch (inAppErr) {
      console.warn('[Serve InApp] Failed to create respondent notice record:', inAppErr.message);
    }

    // ── PRIMARY: Gmail Email to Respondent ───────────────────────────────────
    if (respondentEmail && respondentEmail.includes('@')) {
      const subject = `⚖️ Court Notice: Legal Complaint Filed — Case ${caseRef}`;
      const html = `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;border:1px solid #ddd;border-radius:8px;overflow:hidden">
          <div style="background:#1a3c5e;color:#fff;padding:20px 24px">
            <h2 style="margin:0;font-size:20px">⚖️ Official Court Notice</h2>
            <p style="margin:4px 0 0;font-size:13px;opacity:0.85">Case Reference: ${caseRef}</p>
          </div>
          <div style="padding:24px">
            <p>Dear <strong>${respondentName}</strong>,</p>
            <p>A legal complaint has been filed against you at <strong>${courtName}</strong>.</p>
            <table style="width:100%;border-collapse:collapse;margin:16px 0">
              <tr><td style="padding:8px;background:#f5f5f5;font-weight:bold;width:35%">Case Title</td><td style="padding:8px">${c.title}</td></tr>
              <tr><td style="padding:8px;background:#f5f5f5;font-weight:bold">Case Reference</td><td style="padding:8px">${caseRef}</td></tr>
              <tr><td style="padding:8px;background:#f5f5f5;font-weight:bold">Category</td><td style="padding:8px">${c.category || 'N/A'}</td></tr>
              <tr><td style="padding:8px;background:#f5f5f5;font-weight:bold">Court</td><td style="padding:8px">${courtName}</td></tr>
            </table>
            <p style="color:#c0392b;font-weight:bold">Action Required: Please login to the respondent portal to review the complaint and respond accordingly.</p>
            ${PORTAL_URL ? `<p style="text-align:center;margin:20px 0"><a href="${PORTAL_URL}" target="_blank" style="display:inline-block;background:#1a3c5e;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-size:15px;font-weight:bold">🔐 Login to Respondent Portal</a></p><p style="font-size:12px;color:#555;text-align:center">Or copy this link: <a href="${PORTAL_URL}" target="_blank" style="color:#1a3c5e">${PORTAL_URL}</a></p>` : ''}
            <p style="font-size:12px;color:#666">Do not ignore this notice — timely response is required by law.</p>
          </div>
          <div style="background:#f5f5f5;padding:12px 24px;font-size:12px;color:#888;text-align:center">
            This is an official automated notice from the Court Management System.
          </div>
        </div>`;
      const text = `Dear ${respondentName},\n\nA complaint titled "${c.title}" naming you as a respondent has been filed at ${courtName}.\n\nCase Reference: ${caseRef}\nCategory: ${c.category || 'N/A'}\n\nPlease login to the respondent portal to review and respond.${PORTAL_URL ? `\nRespondent Portal: ${PORTAL_URL}` : ''}\n\nDo not ignore this notice — timely response is required by law.`;
      
      const sent = await sendMail({ to: respondentEmail, subject, text, html });
      if (sent) {
        console.log(`[Serve Email] ✅ Email sent to ${respondentEmail} for case ${caseRef}`);
      }

      // Log to sms_logs table (reused as notification audit log)
      try {
        await db.run(
          `INSERT INTO sms_logs (complaint_id, recipient_phone, message, status) VALUES (?, ?, ?, ?)`,
          [complaintId, respondentEmail, `Email notification sent to ${respondentEmail}`, sent ? 'email_sent' : 'email_failed']
        );
      } catch (logErr) {
        console.warn('[Serve Email] Could not write to sms_logs:', logErr.message);
      }
    } else {
      console.log(`[Serve Email] No valid respondent_email on complaint #${complaintId} (value: "${c.respondent_email}") — email skipped.`);
    }

    // ── BONUS: Telegram if respondent has a linked phone ─────────────────────
    if (c.respondent_phone) {
      const respPhone = normalizePhone(c.respondent_phone);
      const tgText = `⚖️ Official Court Notice\n\nA complaint titled "${c.title}" has been filed against you at ${courtName}.\nCase: ${caseRef}\n\nCheck your email (${respondentEmail || 'on file'}) for full details and login to the respondent portal.`;
      const sentViaTelegram = await sendViaTelegramIfLinked(respPhone, tgText);
      if (sentViaTelegram) {
        console.log(`[Serve Telegram] ✅ Telegram notification also sent to ${respPhone}`);
      }
    }
    return true;
  } catch (err) {
    console.error('notifyRespondentOfComplaint error:', err);
    return false;
  }
}

/**
 * Notify respondent via Gmail (+ Telegram & in-app) when a court session is scheduled.
 *
 * @param {number} complaintId - DB id of the complaint
 * @param {Object} session     - { judge_name, session_date, session_time, courtroom, hearing_type }
 */
async function notifySessionScheduled(complaintId, session) {
  try {
    const c = await db.get('SELECT * FROM complaints WHERE id = ?', [complaintId]);
    if (!c) {
      console.warn(`[Session Notify] Complaint #${complaintId} not found`);
      return;
    }

    const caseRef = c.case_number || '#' + c.id;
    const courtName = c.court_name || 'the relevant court';
    const { judge_name, session_date, session_time, courtroom, hearing_type } = session;

    // ── PRIMARY: Gmail to Respondent ────────────────────────────────────────
    if (c.respondent_email) {
      const subject = `⚖️ Court Hearing Scheduled — Case ${caseRef}`;
      const html = `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;border:1px solid #ddd;border-radius:8px;overflow:hidden">
          <div style="background:#1a3c5e;color:#fff;padding:20px 24px">
            <h2 style="margin:0;font-size:20px">⚖️ Court Hearing Notice</h2>
            <p style="margin:4px 0 0;font-size:13px;opacity:0.85">Case Reference: ${caseRef}</p>
          </div>
          <div style="padding:24px">
            <p>Dear <strong>${c.defendant_name || 'Respondent'}</strong>,</p>
            <p>A court hearing has been scheduled for your case at <strong>${courtName}</strong>.</p>
            <table style="width:100%;border-collapse:collapse;margin:16px 0">
              <tr><td style="padding:8px;background:#f5f5f5;font-weight:bold;width:35%">Case Title</td><td style="padding:8px">${c.title}</td></tr>
              <tr><td style="padding:8px;background:#f5f5f5;font-weight:bold">Case Reference</td><td style="padding:8px">${caseRef}</td></tr>
              <tr><td style="padding:8px;background:#f5f5f5;font-weight:bold">Hearing Type</td><td style="padding:8px">${hearing_type || 'N/A'}</td></tr>
              <tr><td style="padding:8px;background:#f5f5f5;font-weight:bold">Date</td><td style="padding:8px">${session_date || 'TBD'}</td></tr>
              <tr><td style="padding:8px;background:#f5f5f5;font-weight:bold">Time</td><td style="padding:8px">${session_time || 'TBD'}</td></tr>
              <tr><td style="padding:8px;background:#f5f5f5;font-weight:bold">Courtroom</td><td style="padding:8px">${courtroom || 'TBD'}</td></tr>
              <tr><td style="padding:8px;background:#f5f5f5;font-weight:bold">Judge</td><td style="padding:8px">${judge_name || 'TBD'}</td></tr>
            </table>
            <p style="color:#c0392b;font-weight:bold">Your attendance is required. Please login to the respondent portal for further case details.</p>
            ${PORTAL_URL ? `<p style="text-align:center;margin:20px 0"><a href="${PORTAL_URL}" target="_blank" style="display:inline-block;background:#1a3c5e;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-size:15px;font-weight:bold">🔐 Login to Respondent Portal</a></p><p style="font-size:12px;color:#555;text-align:center">Or copy this link: <a href="${PORTAL_URL}" target="_blank" style="color:#1a3c5e">${PORTAL_URL}</a></p>` : ''}
            <p style="font-size:12px;color:#666">Failure to appear may result in a default judgment against you.</p>
          </div>
          <div style="background:#f5f5f5;padding:12px 24px;font-size:12px;color:#888;text-align:center">
            This is an official automated notice from the Court Management System.
          </div>
        </div>`;
      const text = `Dear ${c.defendant_name || 'Respondent'},\n\nA ${hearing_type || 'court hearing'} has been scheduled for case "${c.title}" (${caseRef}) at ${courtName}.\n\nDate: ${session_date || 'TBD'}\nTime: ${session_time || 'TBD'}\nCourtroom: ${courtroom || 'TBD'}\nJudge: ${judge_name || 'TBD'}\n\nYour attendance is required. Login to the respondent portal for further details.${PORTAL_URL ? `\nRespondent Portal: ${PORTAL_URL}` : ''}`;
      await sendMail({ to: c.respondent_email, subject, text, html });
      console.log(`[Session Email] ✅ Email sent to ${c.respondent_email} for case ${caseRef}`);

      // Log to sms_logs for audit
      try {
        await db.run(
          `INSERT INTO sms_logs (complaint_id, recipient_phone, message, status) VALUES (?, ?, ?, ?)`,
          [complaintId, c.respondent_email, `Hearing scheduled email sent to ${c.respondent_email}`, 'email_sent']
        );
      } catch (logErr) {
        console.warn('[Session Email] Could not write to sms_logs:', logErr.message);
      }
    } else {
      console.log(`[Session Email] No respondent_email on complaint #${complaintId} — email skipped.`);
    }

    // ── BONUS: Telegram if respondent has a linked phone ─────────────────────
    if (c.respondent_phone) {
      const normalized = normalizePhone(c.respondent_phone);
      const tgText = `⚖️ Court Hearing Scheduled — Case ${caseRef}\n\nType: ${hearing_type || 'Hearing'}\nDate: ${session_date || 'TBD'} ${session_time || ''}\nCourtroom: ${courtroom || 'TBD'}\nJudge: ${judge_name || 'TBD'}\n\nCheck your email for full details.`;
      const sentViaTelegram = await sendViaTelegramIfLinked(normalized, tgText);
      if (sentViaTelegram) {
        console.log(`[Session Telegram] ✅ Telegram also sent to ${normalized}`);
      }
    }

    // ── Email & In-App notification for both Respondent and Complainant ─────
    try {
      const respUsers = await findRespondentUsersForCase(c);
      if (respUsers.length > 0) {
        for (const ru of respUsers) {
          await createInAppNotification(ru.id, `📅 Court Hearing Scheduled: ${hearing_type || 'Hearing'} on ${session_date || 'TBD'} — Case ${caseRef}`, c.id, ru.email || c.respondent_email || null);
        }
      } else if (c.respondent_email) {
        await createInAppNotification(null, `📅 Court Hearing Scheduled: ${hearing_type || 'Hearing'} on ${session_date || 'TBD'} — Case ${caseRef}`, c.id, c.respondent_email);
      }
      const comp = await _resolveComplainantParty(c);
      if (comp.userId || comp.email) {
        await createInAppNotification(comp.userId, `📅 Court Hearing Scheduled: ${hearing_type || 'Hearing'} on ${session_date || 'TBD'} — Case ${caseRef}`, c.id, comp.email || null);
      }
      if (comp.email && comp.email.includes('@')) {
        await sendMail({
          to: comp.email,
          subject: `⚖️ Court Hearing Scheduled — Case ${caseRef}`,
          text: `Dear ${c.plaintiff_name || comp.username || 'Complainant'},\n\nA ${hearing_type || 'court hearing'} has been scheduled for your case "${c.title}" (${caseRef}) at ${courtName}.\n\nDate: ${session_date || 'TBD'}\nTime: ${session_time || 'TBD'}\nCourtroom: ${courtroom || 'TBD'}\nJudge: ${judge_name || 'TBD'}\n\nView details: ${BASE_URL}/dashboard.html`
        }).catch(() => { });
      }
    } catch (inAppErr) {
      console.warn('[Session] Could not insert in_app_notification:', inAppErr.message);
    }
  } catch (err) {
    console.error('[Notification] notifySessionScheduled error:', err.message || err);
  }
}

/**
 * AI-Powered SMS notification to respondent after judge issues a judgment.
 * Generates personalized message via Gemini API (falls back to template).
 * Logs to sms_logs table for audit.
 *
 * @param {number} complaintId  - DB id of the complaint
 * @param {string} orderDetails - The judge's written order/judgment details
 * @param {string} orderType    - e.g. "Final Judgment", "Dismissal"
 * @param {string} [customSmsText] - The exact SMS text the judge confirmed/edited
 */
async function notifyRespondentJudgmentSms(complaintId, orderDetails, orderType, customSmsText) {
  try {
    const c = await db.get('SELECT * FROM complaints WHERE id = ?', [complaintId]);
    if (!c) {
      console.log('[AI SMS] Complaint not found for SMS:', complaintId);
      return { success: false, error: 'Complaint not found' };
    }

    if (!c.respondent_phone && !c.respondent_email) {
      console.log('[Notice] No respondent phone or email on complaint #' + complaintId + '. Skipping notifications.');
      return { success: false, error: 'No contact information on record' };
    }

    // Use custom text from judge if provided, else regenerate
    const messageText = customSmsText ? customSmsText : await sms.generateSmsContent(c, orderDetails, orderType);

    // ── BONUS: Telegram via phone if linked (supplemental to email) ──────────
    if (c.respondent_phone) {
      c.respondent_phone = normalizePhone(c.respondent_phone);
      const sentViaTelegram = await sendViaTelegramIfLinked(
        c.respondent_phone,
        `⚖️ Court Judgment Issued — Case #${c.case_number || c.id}\n\n${messageText}\n\nCheck your email for full details.`
      );
      if (sentViaTelegram) {
        console.log(`[Judgment Telegram] ✅ Telegram also sent to ${c.respondent_phone}`);
      }
      // Log to sms_logs for audit trail
      try {
        await db.run(
          `INSERT INTO sms_logs (complaint_id, recipient_phone, message, status) VALUES (?, ?, ?, ?)`,
          [complaintId, c.respondent_phone, messageText, sentViaTelegram ? 'telegram' : 'skipped_no_tg_link']
        );
      } catch (logErr) {
        console.warn('[Judgment] Could not log to sms_logs:', logErr.message);
      }
    }

    // Send Email with clickable Respondent Portal link
    if (c.respondent_email) {
      const caseRef = c.case_number || '#' + c.id;
      const subject = `⚖️ Court Judgment Issued: Case ${caseRef}`;
      const html = `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;border:1px solid #ddd;border-radius:8px;overflow:hidden">
          <div style="background:#1a3c5e;color:#fff;padding:20px 24px">
            <h2 style="margin:0;font-size:20px">⚖️ Court Judgment / Order Issued</h2>
            <p style="margin:4px 0 0;font-size:13px;opacity:0.85">Case Reference: ${caseRef}</p>
          </div>
          <div style="padding:24px">
            <p>Dear <strong>${c.defendant_name || 'Respondent'}</strong>,</p>
            <p>A <strong>${orderType}</strong> has been issued by the court regarding case <strong>"${c.title}"</strong>.</p>
            <div style="background:#f8fafc;border-left:4px solid #1a3c5e;padding:12px 16px;margin:16px 0;white-space:pre-wrap">${orderDetails}</div>
            <p style="text-align:center;margin:20px 0">
              <a href="${PORTAL_URL}" target="_blank" style="display:inline-block;background:#1a3c5e;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-size:15px;font-weight:bold">🔐 Login to Respondent Portal</a>
            </p>
            <p style="font-size:12px;color:#555;text-align:center">Direct link: <a href="${PORTAL_URL}" target="_blank" style="color:#1a3c5e">${PORTAL_URL}</a></p>
          </div>
        </div>`;
      const text = `Dear ${c.defendant_name || 'Respondent'},\n\nA ${orderType} has been issued by the court regarding complaint "${c.title}".\n\nJudgment Details:\n${orderDetails}\n\nLogin to the Respondent Portal to view your case updates:\n${PORTAL_URL}`;
      await sendMail({ to: c.respondent_email, subject, text, html });
    }

    // Notify Complainant via email & in-app alongside Respondent
    try {
      const caseRef = c.case_number || '#' + c.id;
      const comp = await _resolveComplainantParty(c);
      if (comp.userId || comp.email) {
        await createInAppNotification(comp.userId, `⚖️ Judgment Issued (${orderType}) on Case ${caseRef}: ${orderDetails.slice(0, 120)}`, c.id, comp.email || null);
      }
      if (comp.email && comp.email.includes('@')) {
        await sendMail({
          to: comp.email,
          subject: `⚖️ Court Judgment Issued: Case ${caseRef}`,
          text: `Dear ${c.plaintiff_name || comp.username || 'Complainant'},\n\nA ${orderType} has been issued by the court regarding your case "${c.title}" (${caseRef}).\n\nJudgment Details:\n${orderDetails}\n\nView your dashboard: ${BASE_URL}/dashboard.html`
        }).catch(() => { });
      }
      const respUsers = await findRespondentUsersForCase(c);
      if (respUsers.length > 0) {
        for (const ru of respUsers) {
          await createInAppNotification(ru.id, `⚖️ Court Notice: A ${orderType} has been issued on case ${caseRef}`, c.id, ru.email || c.respondent_email || null);
        }
      } else if (c.respondent_email) {
        await createInAppNotification(null, `⚖️ Court Notice: A ${orderType} has been issued on case ${caseRef}`, c.id, c.respondent_email);
      }
    } catch (inAppErr) {
      console.warn('[AI SMS] Could not insert in_app_notification:', inAppErr.message);
    }

    return { success: true, message: messageText };
  } catch (err) {
    console.error('[Notification] notifyRespondentJudgmentSms error:', err.message || err);
    return { success: false, error: err.message || 'Unknown error' };
  }
}

/**
 * Ongoing Judge Case Notification — sends updates, hearing dates, rulings, or messages
 * simultaneously (or individually) to Complainant and/or Respondent via In-App + Email.
 */
async function _resolveComplainantParty(c) {
  if (!c) return { userId: null, email: '', username: 'Complainant' };
  const candidateId = c.resolved_complainant_user_id || c.user_id || c.complainant_id || c.complainantId || null;
  let compEmail = String(
    c.resolved_complainant_email || c.complainant_email || c.complainantEmail || c.user_email || ''
  ).trim().toLowerCase();
  let compUsername = c.complainant_username || c.plaintiff_name || 'Complainant';

  if ((!compEmail || !compEmail.includes('@')) && candidateId) {
    try {
      const u = await db.get('SELECT id, username, email FROM users WHERE id = ?', [Number(candidateId)]);
      if (u) {
        if (u.email) compEmail = String(u.email).trim().toLowerCase();
        if (u.username && !c.complainant_username) compUsername = u.username;
      }
    } catch (_) { }
  }
  return {
    userId: candidateId ? Number(candidateId) : null,
    email: compEmail,
    username: compUsername
  };
}

async function notifyJudgeCaseUpdate(complaintId, {
  judgeName = 'Presiding Judge',
  recipientTarget = 'both', // 'both' | 'complainant' | 'respondent'
  updateType = 'Case Update',
  subject = '',
  message = '',
  hearingDate = null,
  hearingTime = null,
  courtroom = null
} = {}) {
  try {
    let c = await db.get(
      `SELECT c.*,
              COALESCE(NULLIF(TRIM(u.username), ''), c.plaintiff_name, 'Complainant') AS complainant_username,
              COALESCE(NULLIF(TRIM(c.complainant_email), ''), NULLIF(TRIM(u.email), '')) AS resolved_complainant_email,
              u.id AS resolved_complainant_user_id
       FROM complaints c
       LEFT JOIN users u ON c.user_id = u.id
       WHERE c.id = ?`,
      [complaintId]
    );
    if (!c && db.getComplaintFromBlob) {
      c = await db.getComplaintFromBlob(complaintId);
    }
    if (!c) return { success: false, error: 'Case not found' };

    const caseRef = c.case_number && c.case_number !== 'Pending Assignment' ? c.case_number : `#${c.id}`;
    const courtName = c.court_name || 'the Court';
    const cleanSubject = subject ? `${subject} — Case ${caseRef}` : `⚖️ Judicial ${updateType}: Case ${caseRef}`;
    const target = String(recipientTarget || 'both').trim().toLowerCase();

    const notifyComplainant = target === 'both' || target === 'complainant';
    const notifyRespondent = target === 'both' || target === 'respondent';

    const hearingBlockHtml = hearingDate
      ? `<p style="background:#eff6ff;border:1px solid #bfdbfe;padding:10px 14px;border-radius:6px;margin:12px 0"><strong>📅 Scheduled Hearing:</strong> ${hearingDate}${hearingTime ? ` at ${hearingTime}` : ''}${courtroom ? ` · Courtroom: ${courtroom}` : ''}</p>`
      : '';
    const hearingBlockText = hearingDate
      ? `\nScheduled Hearing: ${hearingDate}${hearingTime ? ` at ${hearingTime}` : ''}${courtroom ? ` | Courtroom: ${courtroom}` : ''}\n`
      : '';

    const inAppSummary = `⚖️ [${updateType}] Judge ${judgeName} on Case ${caseRef}${subject ? ` — ${subject}` : ''}: ${message.slice(0, 140)}${message.length > 140 ? '...' : ''}`;
    const results = {
      target,
      complainantNotified: false,
      complainantInApp: false,
      complainantEmail: null,
      complainantEmailSent: false,
      respondentNotified: false,
      respondentInApp: false,
      respondentEmail: null,
      respondentEmailSent: false
    };
    const dispatchTasks = [];

    if (notifyComplainant) {
      const comp = await _resolveComplainantParty(c);
      const compEmail = comp.email;
      results.complainantEmail = compEmail || null;

      if (comp.userId || compEmail) {
        const compNotifId = await createInAppNotification(comp.userId, inAppSummary, c.id, compEmail || null);
        results.complainantInApp = Boolean(compNotifId);
      }

      if (compEmail && compEmail.includes('@')) {
        const compHtml = `
          <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;border:1px solid #ddd;border-radius:8px;overflow:hidden">
            <div style="background:#1a3c5e;color:#fff;padding:20px 24px">
              <h2 style="margin:0;font-size:20px">⚖️ Judicial ${updateType}</h2>
              <p style="margin:4px 0 0;font-size:13px;opacity:0.85">Case: "${c.title}" (${caseRef}) · ${courtName}</p>
            </div>
            <div style="padding:24px">
              <p>Dear <strong>${c.plaintiff_name || comp.username || 'Complainant'}</strong>,</p>
              <p><strong>Judge ${judgeName}</strong> has issued an update on your case:</p>
              ${hearingBlockHtml}
              <div style="background:#f8fafc;border-left:4px solid #6366f1;padding:14px;margin:16px 0;white-space:pre-wrap">${message}</div>
              <p style="text-align:center;margin:20px 0">
                <a href="${BASE_URL}/dashboard.html" target="_blank" style="display:inline-block;background:#4f46e5;color:#fff;padding:12px 26px;border-radius:6px;text-decoration:none;font-weight:bold">Open Complainant Dashboard</a>
              </p>
            </div>
          </div>`;
        const compText = `Dear ${c.plaintiff_name || comp.username || 'Complainant'},\n\nJudge ${judgeName} has issued a ${updateType} on your case "${c.title}" (${caseRef}):\n${hearingBlockText}\n${message}\n\nView your dashboard: ${BASE_URL}/dashboard.html`;
        dispatchTasks.push(
          sendMail({ to: compEmail, subject: cleanSubject, text: compText, html: compHtml })
            .then(sent => { results.complainantEmailSent = Boolean(sent); })
            .catch(() => { results.complainantEmailSent = false; })
        );
      }
      results.complainantNotified = results.complainantInApp || results.complainantEmailSent;
    }

    if (notifyRespondent) {
      const respEmail = String(c.respondent_email || c.respondentEmail || '').trim().toLowerCase();
      results.respondentEmail = respEmail || null;

      const respUsers = await findRespondentUsersForCase(c);
      if (respUsers.length > 0) {
        for (const ru of respUsers) {
          const rnId = await createInAppNotification(ru.id, inAppSummary, c.id, (ru.email || respEmail || '').trim().toLowerCase() || null);
          if (rnId) results.respondentInApp = true;
        }
      } else if (respEmail) {
        const rnId = await createInAppNotification(null, inAppSummary, c.id, respEmail);
        if (rnId) results.respondentInApp = true;
      }

      const respPortalLink = `${PORTAL_URL}?caseId=${c.id}`;
      if (respEmail && respEmail.includes('@')) {
        const respHtml = `
          <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;border:1px solid #ddd;border-radius:8px;overflow:hidden">
            <div style="background:#1a3c5e;color:#fff;padding:20px 24px">
              <h2 style="margin:0;font-size:20px">⚖️ Judicial ${updateType}</h2>
              <p style="margin:4px 0 0;font-size:13px;opacity:0.85">Case: "${c.title}" (${caseRef}) · ${courtName}</p>
            </div>
            <div style="padding:24px">
              <p>Dear <strong>${c.defendant_name || 'Respondent'}</strong>,</p>
              <p><strong>Judge ${judgeName}</strong> has issued an update regarding the court case where you are named as respondent:</p>
              ${hearingBlockHtml}
              <div style="background:#f8fafc;border-left:4px solid #1a3c5e;padding:14px;margin:16px 0;white-space:pre-wrap">${message}</div>
              <p style="text-align:center;margin:20px 0">
                <a href="${respPortalLink}" target="_blank" style="display:inline-block;background:#1a3c5e;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-size:15px;font-weight:bold">🔐 Login to Respondent Portal</a>
              </p>
              <p style="font-size:12px;color:#555;text-align:center">Respondent Portal Link: <a href="${respPortalLink}" target="_blank" style="color:#1a3c5e">${respPortalLink}</a></p>
            </div>
          </div>`;
        const respText = `Dear ${c.defendant_name || 'Respondent'},\n\nJudge ${judgeName} has issued a ${updateType} regarding case "${c.title}" (${caseRef}):\n${hearingBlockText}\n${message}\n\nLogin to the Respondent Portal to review and respond:\n${respPortalLink}`;
        dispatchTasks.push(
          sendMail({ to: respEmail, subject: cleanSubject, text: respText, html: respHtml })
            .then(sent => { results.respondentEmailSent = Boolean(sent); })
            .catch(() => { results.respondentEmailSent = false; })
        );
      }

      try {
        await db.run(
          `INSERT INTO sms_logs (complaint_id, recipient_phone, message, status) VALUES (?, ?, ?, ?)`,
          [c.id, respEmail || c.respondent_phone || 'respondent', `[${updateType}] ${message}`, 'judge_notice']
        );
      } catch (_) { }

      if (c.respondent_phone) {
        const respPhone = normalizePhone(c.respondent_phone);
        dispatchTasks.push(sendViaTelegramIfLinked(respPhone, `⚖️ Judge ${updateType} — Case ${caseRef}\n\n${message}\n\nLogin: ${respPortalLink}`).catch(() => { }));
      }
      results.respondentNotified = results.respondentInApp || results.respondentEmailSent;
    }

    if (dispatchTasks.length > 0) {
      await Promise.race([Promise.allSettled(dispatchTasks), new Promise(r => setTimeout(r, 8500))]);
    }
    if (notifyComplainant) results.complainantNotified = results.complainantInApp || results.complainantEmailSent;
    if (notifyRespondent) results.respondentNotified = results.respondentInApp || results.respondentEmailSent;

    return { success: true, ...results };
  } catch (err) {
    console.error('[Notification] notifyJudgeCaseUpdate error:', err.message || err);
    return { success: false, error: err.message };
  }
}

module.exports = {
  notifyNewComplaint,
  notifyStaffNewComplaint,
  notifyStatusChange,
  notifyRemarkAdded,
  notifyRespondentOfComplaint,
  notifySessionScheduled,
  notifyRespondentJudgmentSms,
  notifyJudgeCaseUpdate,
  createInAppNotification,
  findRespondentUsersForCase,
  sendMail
};
