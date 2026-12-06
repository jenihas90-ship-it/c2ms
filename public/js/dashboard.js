let currentUser = null;
let currentComplaintId = null;
let activeNavTab = 'dashboard';
let searchTimeout = null;
let remarkPollTimer = null;
let dashboardRefreshTimer = null; // auto-refresh timer (every 30s)

// Initialize on DOM ready — render immediately from cached session while validating /api/auth/me
document.addEventListener('DOMContentLoaded', async () => {
    const cached = (typeof getCachedSessionUser === 'function') ? getCachedSessionUser() : null;
    if (cached && (cached.role || '').toUpperCase() !== 'RESPONDENT') {
        currentUser = cached;
        setupDashboardView();
    }

    const verifiedUser = await checkAuthSession(false);
    if (verifiedUser) {
        const changed = !cached || Number(cached.id) !== Number(verifiedUser.id) || String(cached.role) !== String(verifiedUser.role);
        currentUser = verifiedUser;
        if (changed) {
            setupDashboardView();
        }
    }

    // Populate country dropdowns
    const countries = ["Afghanistan", "Albania", "Algeria", "Andorra", "Angola", "Antigua and Barbuda", "Argentina", "Armenia", "Australia", "Austria", "Azerbaijan", "Bahamas", "Bahrain", "Bangladesh", "Barbados", "Belarus", "Belgium", "Belize", "Benin", "Bhutan", "Bolivia", "Bosnia and Herzegovina", "Botswana", "Brazil", "Brunei", "Bulgaria", "Burkina Faso", "Burundi", "Côte d'Ivoire", "Cabo Verde", "Cambodia", "Cameroon", "Canada", "Central African Republic", "Chad", "Chile", "China", "Colombia", "Comoros", "Congo (Congo-Brazzaville)", "Costa Rica", "Croatia", "Cuba", "Cyprus", "Czechia (Czech Republic)", "Democratic Republic of the Congo", "Denmark", "Djibouti", "Dominica", "Dominican Republic", "Ecuador", "Egypt", "El Salvador", "Equatorial Guinea", "Eritrea", "Estonia", "Eswatini (fmr. Swaziland)", "Ethiopia", "Fiji", "Finland", "France", "Gabon", "Gambia", "Georgia", "Germany", "Ghana", "Greece", "Grenada", "Guatemala", "Guinea", "Guinea-Bissau", "Guyana", "Haiti", "Holy See", "Honduras", "Hungary", "Iceland", "India", "Indonesia", "Iran", "Iraq", "Ireland", "Israel", "Italy", "Jamaica", "Japan", "Jordan", "Kazakhstan", "Kenya", "Kiribati", "Kuwait", "Kyrgyzstan", "Laos", "Latvia", "Lebanon", "Lesotho", "Liberia", "Libya", "Liechtenstein", "Lithuania", "Luxembourg", "Madagascar", "Malawi", "Malaysia", "Maldives", "Mali", "Malta", "Marshall Islands", "Mauritania", "Mauritius", "Mexico", "Micronesia", "Moldova", "Monaco", "Mongolia", "Montenegro", "Morocco", "Mozambique", "Myanmar (formerly Burma)", "Namibia", "Nauru", "Nepal", "Netherlands", "New Zealand", "Nicaragua", "Niger", "Nigeria", "North Korea", "North Macedonia", "Norway", "Oman", "Pakistan", "Palau", "Palestine State", "Panama", "Papua New Guinea", "Paraguay", "Peru", "Philippines", "Poland", "Portugal", "Qatar", "Romania", "Russia", "Rwanda", "Saint Kitts and Nevis", "Saint Lucia", "Saint Vincent and the Grenadines", "Samoa", "San Marino", "Sao Tome and Principe", "Saudi Arabia", "Senegal", "Serbia", "Seychelles", "Sierra Leone", "Singapore", "Slovakia", "Slovenia", "Solomon Islands", "Somalia", "South Africa", "South Korea", "South Sudan", "Spain", "Sri Lanka", "Sudan", "Suriname", "Sweden", "Switzerland", "Syria", "Tajikistan", "Tanzania", "Thailand", "Timor-Leste", "Togo", "Tonga", "Trinidad and Tobago", "Tunisia", "Turkey", "Turkmenistan", "Tuvalu", "Uganda", "Ukraine", "United Arab Emirates", "United Kingdom", "United States of America", "Uruguay", "Uzbekistan", "Vanuatu", "Venezuela", "Vietnam", "Yemen", "Zambia", "Zimbabwe"];
    const compCountry = document.getElementById('comp-complainant-country');
    const respCountry = document.getElementById('comp-respondent-country');
    if (compCountry && respCountry) {
        countries.forEach(c => {
            compCountry.add(new Option(c, c));
            respCountry.add(new Option(c, c));
        });
    }
});

// Configure UI components based on authenticated user role
function setupDashboardView() {
    // Update sidebar info
    document.getElementById('sidebar-username').textContent = currentUser.username;

    let roleText = 'Citizen';
    let icon = '🧑';
    const activeRole = currentUser.role ? currentUser.role.toUpperCase() : '';

    if (activeRole === 'RESPONDENT') {
        showToast('Access Denied: Respondents must use the Respondent Portal. Redirecting...', true);
        window.location.replace('/respondent.html');
        return;
    }

    if (activeRole === 'ADMIN') {
        roleText = 'System Administrator';
        icon = '🛠️';
    } else if (activeRole === 'CLERK') {
        roleText = 'Registry Clerk';
        icon = '📝';
    } else if (activeRole === 'JUDGE') {
        roleText = 'Honorable Judge';
        icon = '⚖️';
    }

    document.getElementById('sidebar-role').textContent = roleText;
    const avatar = document.getElementById('sidebar-avatar');
    avatar.textContent = icon;

    // Connect actor persistent language state
    if (window.i18n) {
        window.i18n.setActor(activeRole || 'CITIZEN');
        const actorLang = window.i18n.getActorLanguage(activeRole || 'CITIZEN');
        const sel = document.getElementById('global-lang-selector');
        if (sel) sel.value = actorLang;

        // Wrap complaint and remark forms with global validation wrapper
        window.i18n.validator.wrapForm('#complaint-form', { actor: 'CITIZEN' });
        window.i18n.validator.wrapForm('#remark-form', { actor: activeRole || 'CITIZEN' });
    }

    // Hide all role-specific classes by default
    document.querySelectorAll('.role-citizen, .role-staff, .role-admin, .role-clerk, .role-judge').forEach(el => el.classList.add('hidden'));

    const isStaff = ['ADMIN', 'CLERK', 'JUDGE'].includes(activeRole);
    if (isStaff) {
        avatar.classList.add('admin-user');

        // Show all Staff items
        document.querySelectorAll('.role-staff').forEach(el => el.classList.remove('hidden'));

        if (activeRole === 'ADMIN') {
            document.querySelectorAll('.role-admin').forEach(el => el.classList.remove('hidden'));
            document.getElementById('nav-all-complaints').innerHTML = '<span>📁</span> All Complaints';
            document.getElementById('workspace-title').textContent = 'System Overview';
        } else if (activeRole === 'CLERK') {
            document.querySelectorAll('.role-clerk').forEach(el => el.classList.remove('hidden'));
            document.getElementById('nav-all-complaints').innerHTML = '<span>📁</span> Registry Intake';
            document.getElementById('workspace-title').textContent = 'Registry Overview';
        } else if (activeRole === 'JUDGE') {
            document.querySelectorAll('.role-judge').forEach(el => el.classList.remove('hidden'));
            document.getElementById('nav-all-complaints').innerHTML = '<span>⚖️</span> My Caseload';
            document.getElementById('workspace-title').textContent = 'Judicial Overview';
        }
    } else {
        // Show Citizen items
        document.querySelectorAll('.role-citizen').forEach(el => el.classList.remove('hidden'));

        // Hide wizard on main dashboard view by default
        const wizardForm = document.getElementById('file-complaint-section');
        const workspace = document.querySelector('.complaints-workspace');
        if (wizardForm) wizardForm.style.display = 'none';
        if (workspace) workspace.style.gridTemplateColumns = '1fr';
    }

    // Support deep link from landing page (?action=new&lang=...)
    const urlParams = new URLSearchParams(window.location.search);
    const urlLang = urlParams.get('lang');
    if (urlLang && ['en', 'am', 'om'].includes(urlLang) && !isStaff) {
        selectWizardLanguage(urlLang);
    }

    if (urlParams.get('action') === 'new' && !isStaff) {
        switchNav('new');
        setMobNavActive('mob-nav-new');
    } else {
        // Load stats & tickets
        refreshDashboardData();
    }

    // Auto-refresh dashboard every 30 seconds so newly filed complaints
    // appear for all actors without needing a manual page reload.
    if (dashboardRefreshTimer) clearInterval(dashboardRefreshTimer);
    dashboardRefreshTimer = setInterval(() => {
        // Skip refresh while details pane is open to avoid disrupting the user.
        if (!currentComplaintId) {
            refreshDashboardData(true);
        }
    }, 30000);

    // Start polling for notifications for ALL logged-in users (Citizens + Staff)
    startNotificationPolling();
}

// Fetch stats and lists
async function refreshDashboardData(silent = false) {
    const role = currentUser?.role?.toUpperCase();
    const isStaff = ['ADMIN', 'CLERK', 'JUDGE'].includes(role);
    if (isStaff) {
        await loadAdminStats();
    } else {
        // Citizens also load all filed complaints via the shared stats endpoint
        await calculateComplainantMetrics();
    }
    await loadComplaintsList(silent);
}

// Compile metrics from citizen's own complaints via the permanent stats endpoint
async function calculateComplainantMetrics() {
    try {
        // Use /api/complaints/stats to get the permanent totalFiled count (blob-backed,
        // survives Vercel worker rotation) instead of relying on list.length which
        // can show 0 on a cold-start worker before the blob is fully read.
        const stats = await apiRequest('/api/complaints/stats');
        document.getElementById('metric-total-val').textContent = stats.totalFiled ?? stats.total;
        document.getElementById('metric-pending-val').textContent = stats.pending;
        document.getElementById('metric-progress-val').textContent = stats.inProgress;
        document.getElementById('metric-resolved-val').textContent = stats.resolved;
    } catch (error) {
        console.error('Failed to calculate citizen metrics:', error);
        // Fallback: try from the complaints list directly
        try {
            const raw = await apiRequest('/api/complaints');
            const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.complaints) ? raw.complaints : []);
            document.getElementById('metric-total-val').textContent = list.length;
            document.getElementById('metric-pending-val').textContent = list.filter(c => ['Pending', 'Filed', 'Pending Clerk Review', 'Submitted'].includes(c.status)).length;
            document.getElementById('metric-progress-val').textContent = list.filter(c => ['In Progress', 'Under Review', 'Scheduled', 'Verified / Sent to Respondent'].includes(c.status)).length;
            document.getElementById('metric-resolved-val').textContent = list.filter(c => c.status === 'Resolved').length;
        } catch (_) { /* silently fail */ }
    }
}

// Load statistics from Admin API endpoints
async function loadAdminStats() {
    try {
        const stats = await apiRequest('/api/admin/stats');

        // Populate cards
        // metric-total-val shows permanent "ever filed" count from the append-only ledger
        document.getElementById('metric-total-val').textContent = stats.summary.totalFiled ?? stats.summary.total;
        document.getElementById('metric-pending-val').textContent = stats.summary.pending;
        document.getElementById('metric-progress-val').textContent = stats.summary.inProgress;
        document.getElementById('metric-resolved-val').textContent = stats.summary.resolved;

        // Render category visual progress chart
        renderCategoryAnalytics(stats.categoryBreakdown, stats.summary.total);

        // Render priority statistics list
        renderPriorityAnalytics(stats.priorityBreakdown);
    } catch (error) {
        showToast('Failed to load admin dashboard stats', true);
    }
}

// Render dynamic visual charts for Categories
function renderCategoryAnalytics(breakdown, total) {
    const container = document.getElementById('category-chart-list');
    container.innerHTML = '';

    if (!breakdown || breakdown.length === 0) {
        container.innerHTML = `<span style="color:var(--text-muted); font-size: 0.85rem;">No ticket distribution data.</span>`;
        return;
    }

    const categoryColors = {
        Civil: 'bar-teal',
        Criminal: 'bar-purple',
        Family: 'bar-amber',
        Administrative: 'bar-red',
        Other: 'bar-green'
    };

    breakdown.forEach(item => {
        const pct = total > 0 ? Math.round((item.count / total) * 100) : 0;
        const colorClass = categoryColors[item.category] || 'bar-teal';

        const row = document.createElement('div');
        row.className = 'bar-row';
        row.innerHTML = `
      <div class="bar-labels">
        <span class="bar-name">${item.category}</span>
        <span>${item.count} items (${pct}%)</span>
      </div>
      <div class="bar-track">
        <div class="bar-fill ${colorClass}" style="width: ${pct}%"></div>
      </div>
    `;
        container.appendChild(row);
    });
}

// Render priority chips summaries
function renderPriorityAnalytics(breakdown) {
    const container = document.getElementById('priority-chart-list');
    container.innerHTML = '';

    if (!breakdown || breakdown.length === 0) {
        container.innerHTML = `<span style="color:var(--text-muted); font-size:0.85rem;">No priority records.</span>`;
        return;
    }

    const badges = {
        Low: 'prio-low-badge',
        Medium: 'prio-med-badge',
        High: 'prio-high-badge'
    };

    breakdown.forEach(item => {
        const badgeClass = badges[item.priority] || 'prio-med-badge';

        const row = document.createElement('div');
        row.className = 'priority-list-item';
        row.innerHTML = `
      <span class="priority-pill ${badgeClass}">${item.priority} Impact</span>
      <span style="font-weight:600; font-size:0.95rem;">${item.count} tickets</span>
    `;
        container.appendChild(row);
    });
}

// (duplicate calculateComplainantMetrics removed — using correct version above)

function normalizeDropdownFilter(val, wildcardLabel) {
    if (!val) return '';
    const trimmed = String(val).trim();
    if (!trimmed || trimmed.toLowerCase() === 'all' || (wildcardLabel && trimmed.toLowerCase() === wildcardLabel.toLowerCase())) {
        return '';
    }
    return trimmed;
}

// Fetch lists of complaints matching filter requirements
async function loadComplaintsList(silent = false) {
    const container = document.getElementById('complaints-list');
    const searchVal = (document.getElementById('search-input')?.value || '').trim();
    const categoryVal = normalizeDropdownFilter(document.getElementById('filter-category')?.value, 'All Categories');
    const statusVal = normalizeDropdownFilter(document.getElementById('filter-status')?.value, 'All Statuses');
    const regionVal = normalizeDropdownFilter(document.getElementById('filter-region')?.value, 'All Regions');

    if (!silent) {
        container.innerHTML = '<div class="no-complaints">Loading complaints...</div>';
    }

    try {
        // Construct query parameters
        const params = new URLSearchParams();
        if (searchVal) params.append('search', searchVal);
        if (categoryVal) params.append('category', categoryVal);
        if (statusVal) params.append('status', statusVal);
        if (regionVal) params.append('region', regionVal);

        const rawData = await apiRequest(`/api/complaints?${params.toString()}`);
        const data = Array.isArray(rawData)
            ? rawData
            : (Array.isArray(rawData?.complaints) ? rawData.complaints : []);

        container.innerHTML = '';
        if (data.length === 0) {
            container.innerHTML = '<div class="no-complaints">No complaints match your active filter search.</div>';
            return;
        }

        data.forEach(item => {
            // Map statuses & priorities
            let statusClass = 'status-pending-badge';
            if (['In Progress', 'Verified / Sent to Respondent', 'Under Review', 'Scheduled'].includes(item.status)) statusClass = 'status-progress-badge';
            else if (['Resolved', 'Completed'].includes(item.status)) statusClass = 'status-resolved-badge';
            else if (item.status === 'Rejected') statusClass = 'status-reject-badge';

            let prioClass = 'prio-med-badge';
            if (item.priority === 'Low') prioClass = 'prio-low-badge';
            else if (item.priority === 'High') prioClass = 'prio-high-badge';

            const card = document.createElement('div');
            card.className = 'complaint-item-card';
            card.onclick = () => openDetailsInspector(item.id);

            // Admin controls visible per-card for quick actions
            const isStaff = ['ADMIN', 'CLERK', 'JUDGE'].includes(currentUser?.role?.toUpperCase());
            const activeRole = currentUser?.role?.toUpperCase();

            let adminControls = '';
            if (isStaff) {
                adminControls = '<div class="card-admin-actions">';
                if (activeRole === 'ADMIN') {
                    adminControls += `
                        <button class="tiny-btn" onclick="event.stopPropagation(); adminReject(${item.id})">Reject</button>
                        <button class="tiny-btn" onclick="event.stopPropagation(); adminEdit(${item.id})">Edit</button>
                        <button class="tiny-btn" onclick="event.stopPropagation(); adminDelete(${item.id})">Delete</button>
                     `;
                } else if (activeRole === 'JUDGE') {
                    adminControls += `<button class="tiny-btn" onclick="event.stopPropagation(); openDetailsInspector(${item.id})">Adjudicate</button>`;
                } else if (activeRole === 'CLERK') {
                    adminControls += `<button class="tiny-btn" onclick="event.stopPropagation(); openDetailsInspector(${item.id})">Manage</button>`;
                }
                adminControls += '</div>';
            }

            card.innerHTML = `
        <div class="complaint-item-details">
          <div class="complaint-item-title">${escapeHTML(item.title)}</div>
          <div class="complaint-item-descr">${escapeHTML(item.description)}</div>
          <div class="complaint-item-meta">
            <span>Ref: #${item.id}</span>
            ${item.case_number && item.case_number !== 'Pending Assignment' ? `<span>•</span><span>Case: <b>${escapeHTML(item.case_number)}</b></span>` : ''}
            <span>•</span>
            <span class="badge-category">${escapeHTML(item.category)}</span>
            <span>•</span>
            <span>By: <b>${escapeHTML(item.complainant_name || 'Anonymous')}</b></span>
            <span>•</span>
            <span>${formatDate(item.created_at || item.createdAt)}</span>
          </div>
        </div>
        <div class="complaint-item-badges">
          <span class="status-badge ${statusClass}">${item.status}</span>
          <span class="priority-pill ${prioClass}">${item.priority}</span>
        </div>
                            ${adminControls}
                        `;
            container.appendChild(card);
        });
    } catch (error) {
        if (!silent) {
            container.innerHTML = `<div class="no-complaints error" style="color:#dc2626; font-weight:600;">${escapeHTML(error.message || 'Failed to load complaints from API.')}</div>`;
            showToast(error.message || 'Failed to load complaints', true);
        }
    }
}

// Open inspection panel drawer with details and interactive comments
async function openDetailsInspector(id) {
    currentComplaintId = id;
    const pane = document.getElementById('details-pane');

    try {
        const data = await apiRequest(`/api/complaints/${id}`);
        const c = data.complaint;
        const remarks = data.remarks;
        const orders = data.orders || [];

        // Populates fields
        document.getElementById('inspect-title-text').textContent = c.title;
        document.getElementById('inspect-ref-id').textContent = `#${c.id}`;
        document.getElementById('inspect-category').textContent = c.category;
        document.getElementById('inspect-court-name').textContent = c.court_name;
        document.getElementById('inspect-court-address').textContent = c.court_address || '';
        document.getElementById('inspect-case-number').textContent = c.case_number;
        document.getElementById('inspect-parties').textContent = c.parties || 'N/A';
        document.getElementById('inspect-hearing-date').textContent = c.hearing_date || 'N/A';
        document.getElementById('inspect-complainant').textContent = `${c.complainant_name} (${c.complainant_email})`;
        document.getElementById('inspect-date').textContent = formatDate(c.created_at);
        document.getElementById('inspect-desc-text').textContent = c.description;

        // Complainant Location/Contact
        document.getElementById('inspect-comp-phone').textContent = c.complainant_phone || 'None provided';
        document.getElementById('inspect-comp-location').textContent = [c.complainant_kebele ? `Kebele ${c.complainant_kebele}` : null, c.complainant_woreda, c.complainant_region, c.complainant_country].filter(Boolean).join(', ') || 'N/A';
        document.getElementById('inspect-comp-language').textContent = c.complainant_language || 'N/A';

        // Respondent Location/Contact
        const respContactList = [];
        if (c.respondent_phone) respContactList.push(c.respondent_phone);
        if (c.respondent_email) respContactList.push(c.respondent_email);
        document.getElementById('inspect-resp-contact').textContent = respContactList.length > 0 ? respContactList.join(' | ') : 'None provided';
        document.getElementById('inspect-resp-location').textContent = [c.respondent_kebele ? `Kebele ${c.respondent_kebele}` : null, c.respondent_woreda, c.respondent_region, c.respondent_country].filter(Boolean).join(', ') || 'N/A';
        document.getElementById('inspect-resp-language').textContent = c.respondent_language || 'N/A';

        const staffLangRow = document.getElementById('inspector-staff-language-row');
        if (staffLangRow) {
            if (c.clerk_language || c.judge_language || ['admin', 'ADMIN', 'CLERK', 'JUDGE'].includes(currentUser?.role)) {
                staffLangRow.style.display = 'flex';
                document.getElementById('inspect-clerk-language').textContent = c.clerk_language || 'Not set';
                document.getElementById('inspect-judge-language').textContent = c.judge_language || 'Not set';
            } else {
                staffLangRow.style.display = 'none';
            }
        }

        // Status badge class mapping
        const statusEl = document.getElementById('inspect-status-badge');
        statusEl.className = 'status-badge';
        statusEl.textContent = c.status;
        if (['Pending', 'Filed', 'Pending Clerk Review', 'Submitted'].includes(c.status)) statusEl.classList.add('status-pending-badge');
        else if (['In Progress', 'Verified / Sent to Respondent', 'Under Review', 'Scheduled'].includes(c.status)) statusEl.classList.add('status-progress-badge');
        else if (['Resolved', 'Completed'].includes(c.status)) statusEl.classList.add('status-resolved-badge');
        else if (c.status === 'Rejected') statusEl.classList.add('status-reject-badge');

        // Priority pill class mapping
        const prioEl = document.getElementById('inspect-priority-pill');
        prioEl.className = 'priority-pill';
        prioEl.textContent = c.priority;
        if (c.priority === 'Low') prioEl.classList.add('prio-low-badge');
        else if (c.priority === 'Medium') prioEl.classList.add('prio-med-badge');
        else if (c.priority === 'High') prioEl.classList.add('prio-high-badge');

        // Attachments link check
        const docContainer = document.getElementById('inspect-attachment-container');
        if (c.attachment_path) {
            docContainer.classList.remove('hidden');
            document.getElementById('inspect-attachment-link').href = `/api/complaints/${c.id}/attachment`;
        } else {
            docContainer.classList.add('hidden');
        }

        const isStaffViewer = currentUser && ['ADMIN', 'CLERK', 'JUDGE'].includes((currentUser.role || '').toUpperCase());

        // Court Fee Receipt card (visible to Staff and filing Complainant)
        const feeContainer = document.getElementById('inspect-fee-receipt-container');
        const hasCourtFeeReceipt = Boolean(c.court_fee_receipt || c.has_fee_receipt);
        if (feeContainer) {
            if (isStaffViewer || (currentUser && Number(c.user_id) === Number(currentUser.id))) {
                feeContainer.classList.remove('hidden');
                const metaEl = document.getElementById('inspect-fee-meta');
                const dlLink = document.getElementById('inspect-fee-download-link');
                const prevBtn = document.getElementById('inspect-fee-preview-btn');
                const rejEl = document.getElementById('inspect-fee-rejection-note');

                const statusText = c.fee_verified
                    ? '✅ Verified & Approved'
                    : (c.status === 'Rejected' ? '❌ Rejected (Invalid Receipt)' : '⏳ Pending Clerk Review');
                if (metaEl) {
                    metaEl.textContent = `Method: ${c.court_fee_method || 'Not specified'} · ${statusText}${hasCourtFeeReceipt ? '' : ' · No receipt uploaded'}`;
                }
                if (dlLink) {
                    dlLink.href = `/api/complaints/${c.id}/court_fee_receipt`;
                    dlLink.style.display = hasCourtFeeReceipt ? '' : 'none';
                }
                if (prevBtn) {
                    prevBtn.disabled = !hasCourtFeeReceipt;
                    prevBtn.style.opacity = hasCourtFeeReceipt ? '1' : '0.5';
                }
                if (rejEl) {
                    if (c.fee_rejection_reason) {
                        rejEl.textContent = `Rejection Reason: ${c.fee_rejection_reason}`;
                        rejEl.classList.remove('hidden');
                    } else {
                        rejEl.textContent = '';
                        rejEl.classList.add('hidden');
                    }
                }
            } else {
                feeContainer.classList.add('hidden');
            }
        }

        // National ID links (staff only: Clerk, Judge, Admin)
        const nationalIdContainer = document.getElementById('inspect-national-id-container');
        const complainantIdRow = document.getElementById('inspect-complainant-id-row');
        const respondentIdRow = document.getElementById('inspect-respondent-id-row');
        const respondentFeeRow = document.getElementById('inspect-respondent-fee-row');

        if (nationalIdContainer && isStaffViewer) {
            nationalIdContainer.classList.remove('hidden');
            if (c.complainant_national_id) {
                complainantIdRow.classList.remove('hidden');
                document.getElementById('inspect-complainant-id-link').href = `/api/complaints/${c.id}/complainant_national_id`;
            } else {
                complainantIdRow.classList.add('hidden');
            }
            if (c.respondent_national_id) {
                respondentIdRow.classList.remove('hidden');
                document.getElementById('inspect-respondent-id-link').href = `/api/complaints/${c.id}/respondent_national_id`;
            } else {
                respondentIdRow.classList.add('hidden');
            }
            if (respondentFeeRow) {
                if (c.respondent_fee_receipt) {
                    respondentFeeRow.classList.remove('hidden');
                    document.getElementById('inspect-respondent-fee-link').href = `/api/complaints/${c.id}/respondent_fee_receipt`;
                } else {
                    respondentFeeRow.classList.add('hidden');
                }
            }
        } else if (nationalIdContainer) {
            nationalIdContainer.classList.add('hidden');
        }

        // Show citizen edit button if eligible
        if (currentUser && (currentUser.role || '').toUpperCase() === 'CITIZEN' && Number(c.user_id) === Number(currentUser.id) && ['Filed', 'Pending', 'Pending Clerk Review', 'Submitted'].includes(c.status)) {
            document.getElementById('citizen-edit-btn')?.classList.remove('hidden');
        } else {
            document.getElementById('citizen-edit-btn')?.classList.add('hidden');
        }

        // Clerk fee approval / rejection actions
        const roleUpper = (currentUser?.role || '').toUpperCase();
        const isClerkOrAdmin = ['CLERK', 'ADMIN'].includes(roleUpper);
        const serveBtn = document.getElementById('clerk-serve-btn');
        const rejectReceiptBtn = document.getElementById('clerk-reject-receipt-btn');
        const viewReceiptBtn = document.getElementById('clerk-view-receipt-btn');
        if (viewReceiptBtn) {
            viewReceiptBtn.disabled = !hasCourtFeeReceipt;
            viewReceiptBtn.style.opacity = hasCourtFeeReceipt ? '1' : '0.5';
        }
        if (serveBtn) {
            if (isClerkOrAdmin && (!c.is_served || c.status === 'Pending Clerk Review' || c.status === 'Rejected')) {
                serveBtn.classList.remove('hidden');
            } else {
                serveBtn.classList.add('hidden');
            }
        }
        if (rejectReceiptBtn) {
            if (isClerkOrAdmin && !['Closed', 'Completed'].includes(c.status)) {
                rejectReceiptBtn.classList.remove('hidden');
            } else {
                rejectReceiptBtn.classList.add('hidden');
            }
        }

        // Render Orders & Judgments
        const ordersContainer = document.getElementById('inspect-orders');
        if (ordersContainer) {
            if (orders && orders.length > 0) {
                document.getElementById('inspector-orders-section').classList.remove('hidden');
                ordersContainer.innerHTML = orders.map(o => `
                    <div style="background:#ffffff; border:1px solid #e2e8f0; border-left:3px solid var(--primary, #6366f1); padding:0.75rem; border-radius:6px;">
                        <div style="font-weight:600; font-size:0.95rem; margin-bottom:0.25rem;">${escapeHTML(o.order_type)}</div>
                        <div style="font-size:0.78rem; color:var(--text-muted); margin-bottom:0.4rem;">${formatDate(o.created_at)} — Judge: ${escapeHTML(o.judge_name)}</div>
                        <div style="font-size:0.88rem; color:var(--text-main);">${escapeHTML(o.order_details)}</div>
                    </div>
                `).join('');
            } else {
                document.getElementById('inspector-orders-section').classList.add('hidden');
                ordersContainer.innerHTML = '';
            }
        }

        // Render Formal Response Prominently
        const frSection = document.getElementById('inspector-formal-response-section');
        if (frSection) {
            let frText = data.complaint.formal_response;
            if (!frText) {
                const formalRespRemark = remarks.find(r => r.remark.startsWith('[FORMAL RESPONSE]'));
                if (formalRespRemark) frText = formalRespRemark.remark;
            }

            const frAttRow = document.getElementById('inspect-formal-response-attachment-row');
            const frAttLink = document.getElementById('inspect-formal-response-attachment-link');
            const hasRespAtt = !!(c.respondent_attachment || c.respondent_attachment_name);
            if (frAttRow && frAttLink) {
                if (hasRespAtt) {
                    frAttRow.classList.remove('hidden');
                    frAttLink.href = `/api/complaints/${c.id}/respondent_attachment`;
                    frAttLink.textContent = `📎 View Respondent Attachment${c.respondent_attachment_name ? ` (${c.respondent_attachment_name})` : ''}`;
                } else {
                    frAttRow.classList.add('hidden');
                }
            }
            if (frText || hasRespAtt) {
                frSection.classList.remove('hidden');
                let formattedText = escapeHTML(frText || 'Attachment submitted without text.');
                formattedText = formattedText.replace('[FORMAL RESPONSE]\\n', '').replace('[FORMAL RESPONSE]', '');
                document.getElementById('inspect-formal-response-text').innerHTML = formattedText;
            } else {
                frSection.classList.add('hidden');
                document.getElementById('inspect-formal-response-text').innerHTML = '';
            }
        }

        // Enforce Closed/Completed case lock in inspector UI
        const isCaseLocked = ['Closed', 'Completed'].includes(c.status);
        const lockBanner = document.getElementById('inspector-lock-banner');
        if (lockBanner) lockBanner.classList.toggle('hidden', !isCaseLocked);
        const chatInputEl = document.getElementById('chat-input');
        const chatSendBtn = chatInputEl ? chatInputEl.nextElementSibling : null;
        if (chatInputEl) {
            chatInputEl.disabled = isCaseLocked;
            chatInputEl.placeholder = isCaseLocked ? '🔒 Case is Closed/Completed — messaging locked' : 'Type a message...';
        }
        if (chatSendBtn) chatSendBtn.disabled = isCaseLocked;
        const remarkBox = document.getElementById('remark-textarea');
        const remarkBtn = document.querySelector('#remark-form button[type="submit"]');
        if (remarkBox) remarkBox.disabled = isCaseLocked;
        if (remarkBtn) remarkBtn.disabled = isCaseLocked;
        ['judge-notify-btn', 'judge-judgment-btn', 'judge-status-btn', 'citizen-edit-btn', 'clerk-serve-btn', 'clerk-reject-receipt-btn'].forEach(btnId => {
            const b = document.getElementById(btnId);
            if (b) b.disabled = isCaseLocked;
        });

        // Load timeline chat logs
        renderTimelineRemarks(remarks);

        // Slide open the side drawer
        pane.classList.add('open');
        startRemarkPolling();
    } catch (error) {
        showToast('Unable to inspect specified ticket details', true);
    }
}

// Close drawer
function closeDetailsInspector() {
    document.getElementById('details-pane').classList.remove('open');
    currentComplaintId = null;
    stopRemarkPolling();
}

function startRemarkPolling() {
    stopRemarkPolling();
    if (!currentComplaintId) return;
    remarkPollTimer = setInterval(async () => {
        if (!currentComplaintId) return;
        try {
            const data = await apiRequest(`/api/complaints/${currentComplaintId}`);
            renderTimelineRemarks(data.remarks);
        } catch (error) {
            console.error('Chat poll failed:', error);
        }
    }, 8000);
}

function stopRemarkPolling() {
    if (remarkPollTimer) {
        clearInterval(remarkPollTimer);
        remarkPollTimer = null;
    }
}

// Open About modal (shared simple modal)
function openAboutModal() {
    // If modal markup exists on page, show it; otherwise navigate to /about.html
    const modal = document.getElementById('about-modal');
    if (modal) {
        modal.classList.add('open');
    } else {
        window.location.href = '/about.html';
    }
}

// Render dynamic chat messages in the chat panel
function renderTimelineRemarks(remarks) {
    const container = document.getElementById('chat-messages-list');
    const empty = document.getElementById('chat-empty-state');
    if (!container) return;
    container.innerHTML = '';

    if (!remarks || remarks.length === 0) {
        const emptyEl = document.createElement('div');
        emptyEl.id = 'chat-empty-state';
        emptyEl.style.cssText = 'text-align:center; color:var(--text-muted); font-size:0.85rem; margin:auto;';
        emptyEl.textContent = 'No messages yet. Start the conversation below.';
        container.appendChild(emptyEl);
        return;
    }

    const roleColors = {
        'ADMIN': { bg: '#ffe0b2', accent: '#e65100', label: '🛡️ Admin' },
        'admin': { bg: '#ffe0b2', accent: '#e65100', label: '🛡️ Admin' },
        'CLERK': { bg: '#e3f2fd', accent: '#0d47a1', label: '📋 Clerk' },
        'JUDGE': { bg: '#e8f5e9', accent: '#1b5e20', label: '⚖️ Judge' },
        'CITIZEN': { bg: '#f3e5f5', accent: '#6a1b9a', label: '👤 Citizen' },
        'RESPONDENT': { bg: '#fff3e0', accent: '#e65100', label: '🧑‍⚖️ Respondent' },
    };

    remarks.forEach(r => {
        const baseStyle = roleColors[r.role] || { bg: '#f5f5f5', accent: '#333', label: r.role };
        const style = { ...baseStyle };

        let safeRemark = escapeHTML(r.remark);
        let bubbleTypeLabel = style.label;

        // Enhance [FORMAL RESPONSE] for pronounced visibility
        if (safeRemark.startsWith('[FORMAL RESPONSE]')) {
            bubbleTypeLabel = `⚖️ OFFICIAL FORMAL RESPONSE (${style.label})`;
            safeRemark = safeRemark.replace('[FORMAL RESPONSE]', '<div style="color:#d32f2f; font-weight:bold; font-size:1.05rem; margin-bottom:8px; border-bottom:1px solid rgba(211,47,47,0.3); padding-bottom:4px;">⚖️ OFFICIAL FORMAL RESPONSE</div>');
            safeRemark = safeRemark.replace(/═══════════════════════════════════════/g, '<hr style="opacity:0.2; margin:0.5rem 0;">');

            style.bg = '#fff8e1';
            style.accent = '#d32f2f';
        }

        const bubble = document.createElement('div');
        bubble.style.cssText = `
            background: ${style.bg};
            border-left: 3px solid ${style.accent};
            border-radius: 8px;
            padding: 0.5rem 0.75rem;
            max-width: 90%;
            align-self: ${['CITIZEN'].includes(r.role) ? 'flex-start' : 'flex-end'};
            box-shadow: ${safeRemark.includes('OFFICIAL FORMAL RESPONSE') ? '0 4px 6px rgba(0,0,0,0.1)' : 'none'};
        `;
        bubble.innerHTML = `
            <div style="display:flex; justify-content:space-between; gap:1rem; margin-bottom:3px; font-size:0.78rem;">
                <span style="font-weight:700; color:${style.accent};">${bubbleTypeLabel} — ${escapeHTML(r.username)}</span>
                <span style="color:#999; white-space:nowrap;">${formatDate(r.created_at)}</span>
            </div>
            <div style="font-size:0.9rem; color:#333; white-space:pre-wrap;">${safeRemark}</div>
        `;
        container.appendChild(bubble);
    });

    // Scroll to bottom after render
    setTimeout(() => { container.scrollTop = container.scrollHeight; }, 50);
}

// Post feedback comments (legacy form, still works if markup exists)
async function handlePostRemark(event) {
    event.preventDefault();
    const remarkBox = document.getElementById('remark-textarea');
    const remarkStr = remarkBox ? remarkBox.value : '';
    if (!currentComplaintId || !remarkStr.trim()) return;
    try {
        await apiRequest(`/api/complaints/${currentComplaintId}/remarks`, {
            method: 'POST', body: JSON.stringify({ remark: remarkStr })
        });
        if (remarkBox) remarkBox.value = '';
        await openDetailsInspector(currentComplaintId);
        showToast('Remark submitted successfully.');
    } catch (error) {
        showToast(error.message || 'Failed to submit comment feedback', true);
    }
}

// Send chat message from the new inline chat panel
async function sendChatMessage() {
    const input = document.getElementById('chat-input');
    const msg = input ? input.value.trim() : '';
    if (!currentComplaintId || !msg) return;
    input.disabled = true;
    try {
        await apiRequest(`/api/complaints/${currentComplaintId}/remarks`, {
            method: 'POST',
            body: JSON.stringify({ remark: msg })
        });
        input.value = '';
        // Re-fetch and re-render
        const data = await apiRequest(`/api/complaints/${currentComplaintId}`);
        renderTimelineRemarks(data.remarks);
    } catch (error) {
        showToast(error.message || 'Failed to send message', true);
    } finally {
        input.disabled = false;
        input.focus();
    }
}

// Update ticket status (Admin Only)
async function updateStatusAPI(newStatus) {
    if (!currentComplaintId) return;

    try {
        await apiRequest(`/api/complaints/${currentComplaintId}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: newStatus })
        });

        showToast(`Status updated to: ${newStatus}`);

        // Refresh Inspector Details View
        await openDetailsInspector(currentComplaintId);

        // Refresh background metrics and list
        await refreshDashboardData();
    } catch (error) {
        showToast(error.message || 'State modification denied', true);
    }
}

// Admin: Delete complaint (with confirmation)
async function deleteComplaintAPI() {
    if (!currentComplaintId) return;

    const result = await Swal.fire({
        title: 'Delete Complaint?',
        text: "Are you sure you want to permanently delete this complaint? This cannot be undone.",
        icon: 'error',
        showCancelButton: true,
        confirmButtonColor: '#ff4d4f',
        cancelButtonColor: '#3a3a4a',
        confirmButtonText: 'Yes, delete it'
    });

    if (!result.isConfirmed) return;

    try {
        await apiRequest(`/api/complaints/${currentComplaintId}`, { method: 'DELETE' });
        showToast('Complaint deleted successfully.');
        closeDetailsInspector();
        await refreshDashboardData();
    } catch (error) {
        showToast(error.message || 'Failed to delete complaint', true);
    }
}

// Admin: Open a simple edit prompt flow to update core fields
async function openEditComplaint() {
    if (!currentComplaintId) return;

    try {
        const data = await apiRequest(`/api/complaints/${currentComplaintId}`);
        const c = data.complaint;

        let extraFields = '';
        if (currentUser.role === 'CLERK') {
            extraFields = `<input id="swal-clerk-lang" class="swal2-input" placeholder="Clerk Language (Oromic, English, Amharic)" value="${c.clerk_language || ''}">`;
        } else if (currentUser.role === 'JUDGE') {
            extraFields = `<input id="swal-judge-lang" class="swal2-input" placeholder="Judge Language (Oromic, English, Amharic)" value="${c.judge_language || ''}">`;
        }

        const { value: formValues } = await Swal.fire({
            title: 'Edit Complaint Details',
            html:
                `<input id="swal-title" class="swal2-input" placeholder="Title" value="${escapeHTML(c.title || '')}">` +
                `<select id="swal-category" class="swal2-input">
                    <option value="Civil" ${c.category === 'Civil' ? 'selected' : ''}>Civil</option>
                    <option value="Criminal" ${c.category === 'Criminal' ? 'selected' : ''}>Criminal</option>
                    <option value="Family" ${c.category === 'Family' ? 'selected' : ''}>Family</option>
                    <option value="Administrative" ${c.category === 'Administrative' ? 'selected' : ''}>Administrative</option>
                    <option value="Other" ${c.category === 'Other' ? 'selected' : ''}>Other</option>
                </select>` +
                `<select id="swal-priority" class="swal2-input">
                    <option value="Low" ${c.priority === 'Low' ? 'selected' : ''}>Low Priority</option>
                    <option value="Medium" ${c.priority === 'Medium' ? 'selected' : ''}>Medium Priority</option>
                    <option value="High" ${c.priority === 'High' ? 'selected' : ''}>High Priority</option>
                </select>` +
                `<textarea id="swal-desc" class="swal2-textarea" placeholder="Description">${escapeHTML(c.description || '')}</textarea>` +
                extraFields,
            focusConfirm: false,
            showCancelButton: true,
            confirmButtonText: 'Save Changes',
            preConfirm: () => {
                return {
                    title: document.getElementById('swal-title').value,
                    category: document.getElementById('swal-category').value,
                    priority: document.getElementById('swal-priority').value,
                    description: document.getElementById('swal-desc').value,
                    clerk_language: document.getElementById('swal-clerk-lang') ? document.getElementById('swal-clerk-lang').value : (c.clerk_language || ''),
                    judge_language: document.getElementById('swal-judge-lang') ? document.getElementById('swal-judge-lang').value : (c.judge_language || '')
                }
            }
        });

        if (!formValues || !formValues.title) return;

        // Send update to server
        await apiRequest(`/api/complaints/${currentComplaintId}`, {
            method: 'PATCH',
            body: JSON.stringify(formValues)
        });

        showToast('Complaint updated successfully.');
        await openDetailsInspector(currentComplaintId);
        await refreshDashboardData();
    } catch (error) {
        showToast(error.message || 'Failed to update complaint', true);
    }
}

// Language & Wizard Helper Functions
function getWizardFilingLanguage() {
    const radio = document.querySelector('input[name="wizard_filing_lang"]:checked');
    if (radio && radio.value) {
        return radio.value;
    }
    return (window.i18n ? window.i18n.getLanguage() : 'en');
}

function updateWizardScriptBanner() {
    const lang = getWizardFilingLanguage();
    const label = document.getElementById('active-script-label');
    const badge = document.getElementById('active-script-badge');
    if (!label) return;

    if (lang === 'am') {
        label.textContent = "ግዕዝ / አማርኛ (Ge'ez Script: ሀ-ፖ)";
        if (badge) { badge.textContent = "AM"; badge.style.background = "#dcfce7"; badge.style.color = "#15803d"; }
    } else if (lang === 'om') {
        label.textContent = "Qubee Afaan Oromoo (Latin: A-Z, ')";
        if (badge) { badge.textContent = "OM"; badge.style.background = "#eff6ff"; badge.style.color = "#1d4ed8"; }
    } else {
        label.textContent = "English (Latin Alphabet: A-Z)";
        if (badge) { badge.textContent = "EN"; badge.style.background = "#f1f5f9"; badge.style.color = "#0f172a"; }
    }
}

function selectWizardLanguage(lang) {
    const radio = document.querySelector(`input[name="wizard_filing_lang"][value="${lang}"]`);
    if (radio) {
        radio.checked = true;
    }
    document.querySelectorAll('.wizard-lang-card').forEach(card => card.classList.remove('selected'));
    if (radio && radio.closest('.wizard-lang-card')) {
        radio.closest('.wizard-lang-card').classList.add('selected');
    }

    // Update global application language immediately
    if (window.i18n) {
        window.i18n.setLanguage(lang);
    }

    // Pre-populate complainant language in step 3
    const compLang = document.getElementById('comp-complainant-language');
    if (compLang) {
        if (lang === 'am') compLang.value = 'Amharic';
        else if (lang === 'om') compLang.value = 'Oromic';
        else compLang.value = 'English';
    }

    updateWizardScriptBanner();
}

// Step Wizard Logic (6 Steps: 1. Language -> 2. Type -> 3. Parties -> 4. Narrative -> 5. Evidence -> 6. Payment)
function nextWizardStep(step, currentStepToValidate = null) {
    const activeLang = getWizardFilingLanguage();

    // 1. Validation check on current step before moving forward
    if (currentStepToValidate !== null) {
        const currentStepEl = document.getElementById(`wizard-step-${currentStepToValidate}`);
        if (currentStepEl) {
            // Strict input validation (Ethiopian phone, numeric-only, person names, email)
            if (window.StrictValidator) {
                const strictRes = window.StrictValidator.validateContainer(currentStepEl);
                if (!strictRes.isValid) {
                    if (strictRes.firstInvalid) {
                        strictRes.firstInvalid.focus();
                        strictRes.firstInvalid.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }
                    showToast(strictRes.error || 'Please fix the invalid fields before continuing.', true);
                    return;
                }
            }

            // Check native HTML5 input validity
            const inputs = currentStepEl.querySelectorAll('input:not([type="radio"]), select, textarea');
            for (let input of inputs) {
                if (!input.checkValidity()) {
                    input.reportValidity();
                    return; // Stop advancing if HTML5 validation fails
                }
            }

            // Language-Specific Script Validation!
            if (window.i18n && window.i18n.validator) {
                const valResult = window.i18n.validator.validateContainer(currentStepEl, activeLang);
                if (!valResult.isValid) {
                    if (valResult.firstInvalid) {
                        valResult.firstInvalid.focus();
                        valResult.firstInvalid.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }
                    showToast(valResult.error || (window.i18n.t('val_step_has_errors')), true);
                    return; // Stop advancing if script validation fails!
                }
            }
        }
    }

    // Sync complainant language dropdown when moving past step 1
    if (step >= 2) {
        const compLang = document.getElementById('comp-complainant-language');
        if (compLang && (!compLang.value || compLang.value === '')) {
            if (activeLang === 'am') compLang.value = 'Amharic';
            else if (activeLang === 'om') compLang.value = 'Oromic';
            else compLang.value = 'English';
        }
    }

    // Update dynamic script reminder banner when arriving at Step 4 (Narrative)
    if (step === 4) {
        updateWizardScriptBanner();
    }

    // 2. Hide all 6 steps and update progress headers
    for (let i = 1; i <= 6; i++) {
        const stepEl = document.getElementById(`wizard-step-${i}`);
        if (stepEl) stepEl.classList.add(`hidden`);

        const prog = document.getElementById(`prog-${i}`);
        if (prog) {
            if (i === step) {
                prog.style.fontWeight = 'bold';
                prog.style.color = 'var(--color-primary)';
            } else if (i < step) {
                prog.style.fontWeight = '600';
                prog.style.color = '#10b981'; // Completed steps in green
            } else {
                prog.style.fontWeight = 'normal';
                prog.style.color = 'var(--text-muted)';
            }
        }
    }

    // 3. Show target step
    const targetStep = document.getElementById(`wizard-step-${step}`);
    if (targetStep) targetStep.classList.remove('hidden');
}

// File Ticket submission using FormData with language and script verification
async function handleFileComplaint(event) {
    event.preventDefault();

    const activeLang = getWizardFilingLanguage();

    // 0. Strict data-type validation across entire complaint form
    if (window.StrictValidator) {
        const strictCheck = window.StrictValidator.validateContainer('#complaint-form');
        if (!strictCheck.isValid) {
            if (strictCheck.firstInvalid) {
                const parentStep = strictCheck.firstInvalid.closest('.wizard-step');
                if (parentStep && parentStep.id) {
                    const stepNum = parseInt(parentStep.id.replace('wizard-step-', ''), 10);
                    if (!isNaN(stepNum)) nextWizardStep(stepNum);
                }
                strictCheck.firstInvalid.focus();
                strictCheck.firstInvalid.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
            showToast(strictCheck.error || 'Please fix the highlighted validation errors.', true);
            return;
        }
    }

    // 1. Full form script validation across all text inputs
    if (window.i18n && window.i18n.validator) {
        const formValidation = window.i18n.validator.validateContainer('#complaint-form', activeLang);
        if (!formValidation.isValid) {
            if (formValidation.firstInvalid) {
                const parentStep = formValidation.firstInvalid.closest('.wizard-step');
                if (parentStep && parentStep.id) {
                    const stepNum = parseInt(parentStep.id.replace('wizard-step-', ''), 10);
                    if (!isNaN(stepNum)) nextWizardStep(stepNum);
                }
                formValidation.firstInvalid.focus();
                formValidation.firstInvalid.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
            showToast(formValidation.error || window.i18n.t('val_step_has_errors'), true);
            return;
        }
    }

    const title = document.getElementById('comp-title').value;
    const category = document.getElementById('comp-category').value;
    const courtName = document.getElementById('comp-court-name').value;
    const courtAddress = document.getElementById('comp-court-address').value;
    const caseNumber = document.getElementById('comp-case-number').value;
    const hearingDate = document.getElementById('comp-hearing-date').value;
    const complainantName = document.getElementById('comp-complainant-name').value;
    const respondentName = document.getElementById('comp-respondent-name').value;
    const complainantAddress = document.getElementById('comp-complainant-address').value;
    const description = document.getElementById('comp-description').value;

    const complainantPhone = document.getElementById('comp-complainant-phone').value;
    const complainantCountry = document.getElementById('comp-complainant-country').value;
    const complainantRegion = document.getElementById('comp-complainant-region').value;
    const complainantWoreda = document.getElementById('comp-complainant-woreda').value;
    const complainantKebele = document.getElementById('comp-complainant-kebele')?.value || '';
    const complainantNidNum = document.getElementById('comp-complainant-nid-number')?.value || '';
    const complainantAge = document.getElementById('comp-complainant-age')?.value || '';
    
    // Default complainant language to selected filing language if not manually overridden
    let complainantLanguage = document.getElementById('comp-complainant-language')?.value || '';
    if (!complainantLanguage) {
        complainantLanguage = activeLang === 'am' ? 'Amharic' : (activeLang === 'om' ? 'Oromic' : 'English');
    }

    const respondentPhone = document.getElementById('comp-respondent-phone').value;
    const respondentEmail = document.getElementById('comp-respondent-email').value;
    const respondentCountry = document.getElementById('comp-respondent-country').value;
    const respondentRegion = document.getElementById('comp-respondent-region').value;
    const respondentWoreda = document.getElementById('comp-respondent-woreda').value;
    const respondentKebele = document.getElementById('comp-respondent-kebele')?.value || '';
    const respondentNidNum = document.getElementById('comp-respondent-nid-number')?.value || '';
    const respondentLanguage = document.getElementById('comp-respondent-language')?.value || '';

    // Explicit step-by-step required field check (safe with novalidate across all desktop/mobile browsers)
    const requiredSteps = [
        { step: 2, ids: ['comp-category', 'comp-court-name', 'comp-court-address'] },
        { step: 3, ids: ['comp-complainant-name', 'comp-complainant-country', 'comp-complainant-region', 'comp-complainant-woreda', 'comp-complainant-address', 'comp-respondent-name', 'comp-respondent-phone', 'comp-respondent-country', 'comp-respondent-region', 'comp-respondent-woreda'] },
        { step: 4, ids: ['comp-title', 'comp-description'] }
    ];
    for (const grp of requiredSteps) {
        for (const id of grp.ids) {
            const el = document.getElementById(id);
            if (el && (!el.value || !String(el.value).trim())) {
                nextWizardStep(grp.step);
                el.focus();
                showToast('Please complete all required fields before submitting.', true);
                return;
            }
        }
    }

    const fileInput = document.getElementById('comp-attachment');
    const certInput = document.getElementById('comp-low-income-cert');
    const nationalIdInput = document.getElementById('comp-national-id');
    const feeReceiptInput = document.getElementById('comp-fee-receipt');
    const paymentMethodEl = document.querySelector('input[name="comp_payment_method"]:checked');
    const feeOptionEl = document.querySelector('input[name="fee-option"]:checked');
    const submitBtn = event.target.querySelector('button[type="submit"]');

    if (!nationalIdInput || !nationalIdInput.files || nationalIdInput.files.length === 0) {
        showToast('National ID attachment is required. Please upload your National ID.', true);
        nextWizardStep(5);
        return;
    }

    const isWaiver = feeOptionEl && feeOptionEl.value === 'waiver';
    const hasFeeReceipt = feeReceiptInput && feeReceiptInput.files && feeReceiptInput.files.length > 0;
    const hasWaiverCert = certInput && certInput.files && certInput.files.length > 0;

    if (!hasFeeReceipt && !(isWaiver && hasWaiverCert)) {
        showToast('Court fee payment receipt (or low-income waiver certificate) is required.', true);
        nextWizardStep(6);
        return;
    }

    try {
        submitBtn.disabled = true;
        submitBtn.classList.add('loading');

        // Compress large images on client so desktop high-res scans stay within Vercel's 4.5MB payload limit
        const nidFile = await compressImageIfNeeded(nationalIdInput.files[0]);
        const receiptFile = hasFeeReceipt ? await compressImageIfNeeded(feeReceiptInput.files[0]) : null;
        const attFile = (fileInput && fileInput.files && fileInput.files.length > 0) ? await compressImageIfNeeded(fileInput.files[0]) : null;
        const certFile = hasWaiverCert ? await compressImageIfNeeded(certInput.files[0]) : null;

        const totalBytes = [nidFile, receiptFile, attFile, certFile].reduce((sum, f) => sum + (f ? f.size : 0), 0);
        if (totalBytes > 4.2 * 1024 * 1024) {
            showToast('Total attached files exceed 4.2 MB. Please compress or choose smaller PDF/image files.', true);
            return;
        }

        const formData = new FormData();
        formData.append('title', title);
        formData.append('category', category);
        formData.append('court_name', courtName);
        formData.append('court_address', courtAddress);
        formData.append('case_number', caseNumber);
        formData.append('hearing_date', hearingDate);
        formData.append('complainant_name', complainantName);
        formData.append('respondent_name', respondentName);
        formData.append('complainant_address', complainantAddress);
        formData.append('description', description);

        formData.append('complainant_phone', complainantPhone);
        formData.append('complainant_country', complainantCountry);
        formData.append('complainant_region', complainantRegion);
        formData.append('complainant_woreda', complainantWoreda);
        formData.append('complainant_kebele', complainantKebele);
        if (complainantNidNum) formData.append('complainant_nid_number', complainantNidNum);
        if (complainantAge) formData.append('complainant_age', complainantAge);
        formData.append('complainant_language', complainantLanguage);

        formData.append('respondent_phone', respondentPhone);
        formData.append('respondent_email', respondentEmail);
        formData.append('respondent_country', respondentCountry);
        formData.append('respondent_region', respondentRegion);
        formData.append('respondent_woreda', respondentWoreda);
        formData.append('respondent_kebele', respondentKebele);
        if (respondentNidNum) formData.append('respondent_nid_number', respondentNidNum);
        formData.append('respondent_language', respondentLanguage);

        formData.append('national_id', nidFile);

        if (paymentMethodEl) {
            formData.append('court_fee_method', paymentMethodEl.value);
        }

        if (receiptFile) {
            formData.append('court_fee_receipt', receiptFile);
        } else if (certFile) {
            formData.append('court_fee_receipt', certFile);
        }

        if (attFile) {
            formData.append('attachment', attFile);
        }

        if (certFile) {
            formData.append('low_income_cert', certFile);
        }

        await apiRequest('/api/complaints', {
            method: 'POST',
            body: formData
        });

        showToast('Complaint submitted! Status: Pending Clerk Review.');

        // Reset form fields
        event.target.reset();
        document.getElementById('file-name-info')?.classList.add('hidden');
        document.getElementById('nid-file-name-info')?.classList.add('hidden');
        const payDisplay = document.getElementById('citizen-payment-code-display');
        if (payDisplay) payDisplay.style.display = 'none';
        const uploadInst = document.getElementById('upload-instruction');
        if (uploadInst) uploadInst.textContent = 'Drop file here (PDF, Images, DOCX, TXT)';

        // Return to wizard step 1, update metrics, and show submitted complaints list
        selectWizardLanguage(activeLang);
        nextWizardStep(1);
        await calculateComplainantMetrics();
        switchNav('complaints');
    } catch (error) {
        showToast(error.message || 'Failed to submit concern ticket.', true);
    } finally {
        submitBtn.disabled = false;
        submitBtn.classList.remove('loading');
    }
}

// Toggle citizen payment vs waiver view
function toggleCitizenFeeView(mode) {
    const payView = document.getElementById('citizen-fee-payment-view');
    const waiverView = document.getElementById('citizen-fee-waiver-view');
    const uploadLabel = document.getElementById('citizen-fee-upload-label');
    if (mode === 'pay') {
        if (payView) payView.style.display = 'block';
        if (waiverView) waiverView.style.display = 'none';
        if (uploadLabel) uploadLabel.textContent = 'Upload Payment Receipt (Required)';
    } else {
        if (payView) payView.style.display = 'none';
        if (waiverView) waiverView.style.display = 'block';
        if (uploadLabel) uploadLabel.textContent = 'Upload Poverty/Low-Income Certificate (Required)';
    }
}

// Generate a simple payment order/reference code for citizen
function generateCitizenPaymentCode() {
    const methodEl = document.querySelector('input[name="comp_payment_method"]:checked');
    if (!methodEl) return;
    const method = methodEl.value;
    const orderCode = 'ORD-' + Math.random().toString(36).substring(2, 8).toUpperCase();
    const ref = 'CMS-' + Date.now().toString(36).toUpperCase();

    // Fixed court fee — same amount for all payment methods
    const amount = 500;

    const display = document.getElementById('citizen-payment-code-display');
    if (!display) return;

    // Build the entire box content dynamically so Amount Due always renders
    // regardless of which HTML version the browser has cached.
    display.style.display = 'block';
    display.innerHTML = `
        <p style="font-size:0.83rem; margin-bottom:0.5rem;">Pay via <span style="font-weight:700;">${method}</span>:</p>
        <div style="display:flex; justify-content:space-between; margin-bottom:0.35rem;">
            <span style="font-size:0.78rem; color:var(--text-muted);">Order Code:</span>
            <strong style="font-family:monospace; color:var(--primary);">${orderCode}</strong>
        </div>
        <div style="display:flex; justify-content:space-between; margin-bottom:0.35rem;">
            <span style="font-size:0.78rem; color:var(--text-muted);">Payment Ref:</span>
            <strong style="font-family:monospace; color:var(--primary);">${ref}</strong>
        </div>
        <div style="display:flex; justify-content:space-between; margin-top:0.5rem; padding-top:0.5rem; border-top:1px dashed rgba(99,102,241,0.25);">
            <span style="font-size:0.78rem; color:var(--text-muted); font-weight:600;">Amount Due:</span>
            <strong style="font-family:monospace; color:#3fb950; font-size:0.95rem;">${amount.toLocaleString()} ETB</strong>
        </div>
    `;
}

// Automatically compress large image files (> 500 KB) on client before upload
function compressImageIfNeeded(file) {
    return new Promise((resolve) => {
        if (!file || !file.type || !file.type.startsWith('image/') || file.type === 'image/gif' || file.size <= 500 * 1024) {
            return resolve(file);
        }
        const reader = new FileReader();
        reader.onload = (e) => {
            const img = new Image();
            img.onload = () => {
                const MAX_DIM = 1600;
                let width = img.width;
                let height = img.height;
                if (width > MAX_DIM || height > MAX_DIM) {
                    if (width > height) {
                        height = Math.round((height * MAX_DIM) / width);
                        width = MAX_DIM;
                    } else {
                        width = Math.round((width * MAX_DIM) / height);
                        height = MAX_DIM;
                    }
                }
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);
                canvas.toBlob((blob) => {
                    if (blob && blob.size < file.size) {
                        const baseName = (file.name || 'upload').replace(/\.[^.]+$/, '');
                        resolve(new File([blob], baseName + '.jpg', { type: 'image/jpeg' }));
                    } else {
                        resolve(file);
                    }
                }, 'image/jpeg', 0.78);
            };
            img.onerror = () => resolve(file);
            img.src = e.target.result;
        };
        reader.onerror = () => resolve(file);
        reader.readAsDataURL(file);
    });
}

// Inform complainant which file is selected in styling wrapper
function fileSelectedNotify(input, infoId = 'file-name-info', textId = 'upload-instruction') {
    const info = document.getElementById(infoId);
    const textVal = document.getElementById(textId);

    if (input.files.length > 0) {
        const filename = input.files[0].name;
        info.textContent = `Attached: ${filename}`;
        info.classList.remove('hidden');
        textVal.textContent = 'Change selected file';
    } else {
        info.classList.add('hidden');
        textVal.textContent = 'Drop files here or click to upload';
    }
}

// Sidebar Navigation filter links switching
function switchNav(tab, overrideStatus = null) {
    activeNavTab = tab;

    const navItems = document.querySelectorAll('.nav-item');
    navItems.forEach(el => el.classList.remove('active'));

    const statusFilter = document.getElementById('filter-status');
    const titleEl = document.getElementById('workspace-title');
    const isStaff = ['ADMIN', 'admin', 'CLERK', 'JUDGE'].includes(currentUser?.role);

    // Reset visibility of main columns
    const listContainer = document.querySelector('.list-section');
    const wizardForm = document.getElementById('file-complaint-section');
    const workspace = document.querySelector('.complaints-workspace');

    if (listContainer) listContainer.style.display = 'block';
    if (wizardForm) wizardForm.style.display = 'none';
    if (workspace) workspace.style.gridTemplateColumns = '1.6fr 1fr';

    if (tab === 'dashboard') {
        document.getElementById('nav-dashboard')?.classList.add('active');
        setMobNavActive('mob-nav-dashboard');
        statusFilter.value = '';
        titleEl.textContent = 'Overview';

        document.getElementById('metrics-panel').classList.remove('hidden');
        if (isStaff) {
            document.getElementById('admin-charts-section').classList.remove('hidden');
        } else {
            // Hide the wizard on the dashboard view for citizens
            if (wizardForm) {
                wizardForm.style.display = 'none';
            }
            if (workspace) {
                workspace.style.gridTemplateColumns = '1fr';
            }
        }
    } else if (tab === 'complaints') {
        document.getElementById('nav-all-complaints')?.classList.add('active');
        setMobNavActive('mob-nav-complaints');

        if (overrideStatus !== null) {
            statusFilter.value = overrideStatus;
        } else {
            statusFilter.value = '';
        }

        let headerText = 'Total Active Complaints';
        const activeRole = currentUser?.role || '';

        if (overrideStatus) headerText = overrideStatus + ' Complaints';
        else if (activeRole === 'CLERK') headerText = 'Registry Intake Queue';
        else if (activeRole === 'JUDGE') headerText = 'Judicial Caseload';

        titleEl.textContent = headerText;

        // Hide top metrics to give a clean "open list" view
        document.getElementById('metrics-panel').classList.add('hidden');
        document.getElementById('admin-charts-section').classList.add('hidden');

        // Make the list take full width, hide wizard
        if (workspace) workspace.style.gridTemplateColumns = '1fr';

        window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (tab === 'new' && (!isStaff)) {
        document.getElementById('nav-new-complaint')?.classList.add('active');
        setMobNavActive('mob-nav-new');
        titleEl.textContent = 'Submit New Ticket';

        document.getElementById('metrics-panel').classList.add('hidden');

        // Hide the list, show the wizard full width
        if (listContainer) listContainer.style.display = 'none';
        if (workspace) workspace.style.gridTemplateColumns = '1fr';
        if (wizardForm) {
            wizardForm.style.display = 'block';
            wizardForm.classList.remove('hidden');
        }
    }

    loadComplaintsList();
}

// Sync mobile bottom nav active state
function setMobNavActive(activeId) {
    document.querySelectorAll('.mob-nav-btn').forEach(btn => btn.classList.remove('active'));
    const activeBtn = document.getElementById(activeId);
    if (activeBtn) activeBtn.classList.add('active');
}

// Trigger query inputs searching with debouncing delay
function triggerSearch() {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
        loadComplaintsList();
    }, 350);
}

// Clear active system session
async function handleLogout() {
    if (typeof clearCachedSessionUser === 'function') clearCachedSessionUser();
    const nl = document.getElementById('notif-list');
    if (nl) nl.innerHTML = '';
    try {
        await apiRequest('/api/auth/logout', { method: 'POST' });
        showToast('Logging out...');
        setTimeout(() => {
            // Use replace() so the dashboard is removed from browser history.
            // The back button will NOT be able to return to this page after logout.
            window.location.replace('/');
        }, 800);
    } catch (error) {
        showToast('Failed to log out correctly', true);
    }
}

// Simple HTML escaping helper for client safety
function escapeHTML(str) {
    if (!str) return '';
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

// Per-item admin helpers used by inline card buttons
async function adminDelete(id) {
    if (!confirm('Delete this complaint permanently?')) return;
    try {
        await apiRequest(`/api/complaints/${id}`, { method: 'DELETE' });
        showToast('Complaint deleted');
        if (currentComplaintId === id) closeDetailsInspector();
        await refreshDashboardData();
    } catch (err) {
        showToast(err.message || 'Delete failed', true);
    }
}

async function adminEdit(id) {
    try {
        const data = await apiRequest(`/api/complaints/${id}`);
        const c = data.complaint;
        const title = prompt('Edit Title:', c.title);
        if (title === null) return;
        const category = prompt('Edit Category (Civil, Criminal, Family, Administrative, Other):', c.category);
        if (category === null) return;
        const priority = prompt('Edit Priority (Low, Medium, High):', c.priority);
        if (priority === null) return;
        const description = prompt('Edit Description:', c.description);
        if (description === null) return;

        await apiRequest(`/api/complaints/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ title, category, priority, description })
        });
        showToast('Complaint updated');
        if (currentComplaintId === id) await openDetailsInspector(id);
        await refreshDashboardData();
    } catch (err) {
        showToast(err.message || 'Edit failed', true);
    }
}

async function adminReject(id) {
    try {
        await apiRequest(`/api/complaints/${id}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'Rejected' })
        });
        showToast('Complaint rejected');
        if (currentComplaintId === id) await openDetailsInspector(id);
        await refreshDashboardData();
    } catch (err) {
        showToast(err.message || 'Reject failed', true);
    }
}

async function citizenEdit() {
    if (!currentComplaintId) return;
    try {
        const data = await apiRequest(`/api/complaints/${currentComplaintId}`);
        const c = data.complaint;
        if (!['Filed', 'Pending', 'Pending Clerk Review', 'Submitted'].includes(c.status)) {
            showToast('Cannot edit complaint after it is officially accepted.', true);
            return;
        }

        const { value: formValues } = await Swal.fire({
            title: 'Edit Complaint',
            html:
                `<input id="swal-title" class="swal2-input" placeholder="Title" value="${escapeHTML(c.title || '')}">` +
                `<select id="swal-category" class="swal2-input">
                    <option value="Civil" ${c.category === 'Civil' ? 'selected' : ''}>Civil</option>
                    <option value="Criminal" ${c.category === 'Criminal' ? 'selected' : ''}>Criminal</option>
                    <option value="Family" ${c.category === 'Family' ? 'selected' : ''}>Family</option>
                    <option value="Administrative" ${c.category === 'Administrative' ? 'selected' : ''}>Administrative</option>
                    <option value="Other" ${c.category === 'Other' ? 'selected' : ''}>Other</option>
                </select>` +
                `<textarea id="swal-desc" class="swal2-textarea" placeholder="Description">${escapeHTML(c.description || '')}</textarea>`,
            focusConfirm: false,
            showCancelButton: true,
            confirmButtonText: 'Save Changes',
            preConfirm: () => {
                return {
                    title: document.getElementById('swal-title').value,
                    category: document.getElementById('swal-category').value,
                    description: document.getElementById('swal-desc').value
                }
            }
        });

        if (!formValues || !formValues.title) return;

        await apiRequest(`/api/complaints/${currentComplaintId}`, {
            method: 'PATCH',
            body: JSON.stringify(formValues)
        });
        showToast('Complaint updated successfully');
        await openDetailsInspector(currentComplaintId);
        await refreshDashboardData();
    } catch (err) {
        showToast(err.message || 'Edit failed', true);
    }
}

// ==========================================
// Specialized Roles Frontend Handlers
// ==========================================

async function openScheduleHearing() {
    if (!currentComplaintId) return;

    const { value: formValues } = await Swal.fire({
        title: 'Schedule Hearing',
        html:
            '<input id="swal-type" class="swal2-input" placeholder="Hearing Type (Preliminary, etc.)" value="Preliminary">' +
            '<input id="swal-date" type="date" class="swal2-input" value="' + new Date().toISOString().split('T')[0] + '">' +
            '<input id="swal-time" type="time" class="swal2-input" value="10:00">' +
            '<input id="swal-judge" class="swal2-input" placeholder="Judge Name">' +
            '<input id="swal-court" class="swal2-input" placeholder="Courtroom">',
        focusConfirm: false,
        showCancelButton: true,
        confirmButtonText: 'Schedule',
        preConfirm: () => {
            return {
                hearing_type: document.getElementById('swal-type').value,
                session_date: document.getElementById('swal-date').value,
                session_time: document.getElementById('swal-time').value,
                judge_name: document.getElementById('swal-judge').value,
                courtroom: document.getElementById('swal-court').value
            }
        }
    });

    if (!formValues || !formValues.hearing_type) return;

    try {
        await apiRequest('/api/clerk/schedule', {
            method: 'POST',
            body: JSON.stringify({
                complaint_id: currentComplaintId,
                ...formValues
            })
        });
        showToast('Hearing scheduled successfully.');
        await openDetailsInspector(currentComplaintId);
        await refreshDashboardData();
    } catch (err) {
        showToast(err.message || 'Failed to schedule hearing.', true);
    }
}

async function openFeeReceiptPreview() {
    if (!currentComplaintId) return;
    const url = `/api/complaints/${currentComplaintId}/court_fee_receipt`;
    try {
        const res = await fetch(url, { credentials: 'include', cache: 'no-store' });
        if (!res.ok) {
            let errMsg = 'No court fee receipt available for this case.';
            try { const j = await res.json(); if (j.error) errMsg = j.error; } catch (_) { }
            showToast(errMsg, true);
            return;
        }
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        const blob = await res.blob();
        const objUrl = URL.createObjectURL(blob);

        let bodyHtml = '';
        if (ct.includes('pdf')) {
            bodyHtml = `<iframe src="${objUrl}" style="width:100%;height:420px;border:1px solid #cbd5e1;border-radius:8px;"></iframe>`;
        } else if (ct.startsWith('image/')) {
            bodyHtml = `<img src="${objUrl}" alt="Court Fee Receipt" style="max-width:100%;max-height:420px;border-radius:8px;border:1px solid #cbd5e1;object-fit:contain;">`;
        } else {
            bodyHtml = `<p style="font-size:0.9rem;color:#475569;">Receipt loaded (${escapeHTML(ct || 'file')}). Click below to open or download.</p>`;
        }

        await Swal.fire({
            title: `🧾 Court Fee Receipt · Case #${currentComplaintId}`,
            html: `${bodyHtml}<div style="margin-top:0.75rem;"><a href="${url}" target="_blank" style="color:#2563eb;font-weight:600;text-decoration:none;">⬇ Open / Download Receipt in New Tab</a></div>`,
            width: 680,
            confirmButtonText: 'Close',
            didClose: () => { try { URL.revokeObjectURL(objUrl); } catch (_) { } }
        });
    } catch (err) {
        showToast(err.message || 'Could not load court fee receipt.', true);
    }
}

async function serveComplaint() {
    if (!currentComplaintId) return;

    const result = await Swal.fire({
        title: 'Verify Fee & Send Notice to Respondent?',
        text: "Have you verified the Court Fee Receipt? Clicking Approve will mark the case 'Verified / Sent to Respondent' and immediately email the official court notice with the Respondent Portal link.",
        icon: 'question',
        showCancelButton: true,
        confirmButtonColor: '#15803d',
        cancelButtonColor: '#64748b',
        confirmButtonText: '✅ Approve & Send Notice'
    });

    if (!result.isConfirmed) return;

    const btn = document.getElementById('clerk-serve-btn');
    if (btn) btn.disabled = true;
    try {
        const res = await apiRequest('/api/clerk/approve-send', {
            method: 'POST',
            body: JSON.stringify({ complaint_id: currentComplaintId })
        });
        showToast(res.message || 'Court fee verified and official notice sent to respondent!');
        await openDetailsInspector(currentComplaintId);
        await refreshDashboardData();
    } catch (err) {
        showToast(err.message || 'Failed to verify fee and send notice.', true);
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function rejectFeeReceipt() {
    if (!currentComplaintId) return;

    const { value: reason, isConfirmed } = await Swal.fire({
        title: 'Reject / Request Valid Receipt',
        input: 'textarea',
        inputLabel: 'Reason for rejecting the court fee receipt (sent only to the complainant):',
        inputPlaceholder: 'e.g., Receipt image is blurry, wrong amount, or invalid reference number.',
        inputValue: 'Invalid or unreadable court fee receipt. Please submit a valid payment receipt.',
        showCancelButton: true,
        confirmButtonColor: '#dc2626',
        confirmButtonText: '❌ Reject Receipt',
        inputValidator: (v) => (!v || !v.trim()) ? 'Please enter a rejection reason for the complainant.' : null
    });

    if (!isConfirmed) return;

    try {
        const res = await apiRequest('/api/clerk/reject-receipt', {
            method: 'POST',
            body: JSON.stringify({ complaint_id: currentComplaintId, reason: reason.trim() })
        });
        showToast(res.message || 'Receipt rejected and complainant notified.');
        await openDetailsInspector(currentComplaintId);
        await refreshDashboardData();
    } catch (err) {
        showToast(err.message || 'Failed to reject receipt.', true);
    }
}




// State variables for the AI SMS modal judgment flow
let _pendingJudgmentData = null;

async function openIssueJudgment() {
    if (!currentComplaintId) return;

    const { value: formValues } = await Swal.fire({
        title: 'Issue Judgment / Order',
        html:
            '<select id="swal-order-type" class="swal2-input">' +
            '<option value="Final Judgment">Final Judgment</option>' +
            '<option value="Interim">Interim Order</option>' +
            '<option value="Dismissal">Dismissal</option>' +
            '<option value="Settlement">Settlement</option>' +
            '<option value="Appeal">Appeal</option>' +
            '</select>' +
            '<input id="swal-comp-amount" type="text" data-validate="numeric" data-label="Compensation Amount" maxlength="12" class="swal2-input" placeholder="Compensation Amount (digits only, optional)">' +
            '<textarea id="swal-order-details" class="swal2-textarea" placeholder="Enter Order/Judgment Details here..." style="width: 85%; height: 110px;"></textarea>' +
            '<div style="text-align: left; padding: 8px 20px;">' +
            '<label style="font-size:0.85rem;font-weight:600;display:block;margin-bottom:4px;">Case Status After Order:</label>' +
            '<select id="swal-order-status" class="swal2-input" style="margin:0;width:100%;">' +
            '<option value="Resolved">Resolved</option>' +
            '<option value="Closed">Closed (Locks Case)</option>' +
            '<option value="Completed">Completed (Locks Case)</option>' +
            '<option value="">Keep Current Status Active</option>' +
            '</select>' +
            '</div>',
        focusConfirm: false,
        showCancelButton: true,
        confirmButtonText: 'Preview & Send',
        didOpen: () => {
            if (window.StrictValidator) window.StrictValidator.attachAll(Swal.getHtmlContainer());
        },
        preConfirm: () => {
            if (window.StrictValidator) {
                const check = window.StrictValidator.validateContainer(Swal.getHtmlContainer());
                if (!check.isValid) {
                    Swal.showValidationMessage(check.error);
                    return false;
                }
            }
            const details = document.getElementById('swal-order-details').value.trim();
            if (!details) {
                Swal.showValidationMessage('Order details cannot be empty');
                return false;
            }
            return {
                order_type: document.getElementById('swal-order-type').value,
                order_details: details,
                compensation_amount: document.getElementById('swal-comp-amount').value.trim(),
                status: document.getElementById('swal-order-status').value || null
            };
        }
    });

    if (!formValues || !formValues.order_details) return;

    const { order_type, order_details, compensation_amount, status } = formValues;

    // Store pending judgment data
    _pendingJudgmentData = { complaint_id: currentComplaintId, order_type, order_details, compensation_amount, status };

    // Show the AI SMS Preview modal
    const modal = document.getElementById('ai-sms-modal');
    const phoneEl = document.getElementById('ai-sms-phone');
    const recipientEl = document.getElementById('ai-sms-recipient-name');
    const smsTextEl = document.getElementById('ai-sms-text');
    const charCountEl = document.getElementById('ai-sms-char-count');
    const aiBadge = document.getElementById('ai-sms-ai-badge');
    const noPhoneNote = document.getElementById('ai-sms-no-phone-note');
    const confirmBtn = document.getElementById('ai-sms-confirm-btn');

    // Show modal with loading state
    smsTextEl.value = '⏳ Generating AI message...';
    smsTextEl.disabled = true;
    confirmBtn.disabled = true;
    confirmBtn.textContent = '⏳ Generating...';
    noPhoneNote.style.display = 'none';
    aiBadge.style.display = 'none';
    modal.style.display = 'flex';

    try {
        const params = new URLSearchParams({
            complaint_id: currentComplaintId,
            order_type,
            order_details
        });
        const preview = await apiRequest(`/api/judge/sms-preview?${params.toString()}`);

        if (!preview.phone || !preview.sms) {
            // No phone number — show warning but allow judgment
            noPhoneNote.style.display = 'block';
            phoneEl.textContent = 'N/A';
            recipientEl.textContent = '';
            smsTextEl.value = '';
            smsTextEl.disabled = true;
            confirmBtn.textContent = '⚖️ Confirm Judgment (No SMS)';
        } else {
            phoneEl.textContent = preview.phone;
            recipientEl.textContent = preview.respondent || '';
            smsTextEl.value = preview.sms;
            smsTextEl.disabled = false;
            charCountEl.textContent = preview.sms.length;
            if (preview.aiGenerated) {
                aiBadge.style.display = 'inline-block';
            }
            confirmBtn.textContent = '⚖️ Confirm & Send SMS';
        }
    } catch (err) {
        smsTextEl.value = 'Failed to generate preview. The judgment will still be saved.';
        confirmBtn.textContent = '⚖️ Confirm Judgment';
    }

    smsTextEl.oninput = () => {
        charCountEl.textContent = smsTextEl.value.length;
    };

    smsTextEl.disabled = false;
    confirmBtn.disabled = false;
}

function cancelAiSmsModal() {
    const modal = document.getElementById('ai-sms-modal');
    modal.style.display = 'none';
    _pendingJudgmentData = null;
}

async function confirmJudgmentWithSms() {
    if (!_pendingJudgmentData) return;

    const confirmBtn = document.getElementById('ai-sms-confirm-btn');
    confirmBtn.disabled = true;
    confirmBtn.textContent = '⏳ Saving...';

    // Get the exact text the judge reviewed/edited
    const custom_sms_text = document.getElementById('ai-sms-text').value;

    try {
        await apiRequest('/api/judge/adjudicate', {
            method: 'POST',
            body: JSON.stringify({
                ..._pendingJudgmentData,
                custom_sms_text
            })
        });

        // Close modal
        document.getElementById('ai-sms-modal').style.display = 'none';
        _pendingJudgmentData = null;

        showToast('✅ Judgment issued. AI SMS dispatched to respondent.');
        await openDetailsInspector(currentComplaintId);
        await refreshDashboardData();
    } catch (err) {
        showToast(err.message || 'Failed to issue judgment.', true);
        confirmBtn.disabled = false;
        confirmBtn.textContent = '⚖️ Confirm & Send SMS';
    }
}

async function openConfidentialNotes() {
    if (!currentComplaintId) return;

    const result = await Swal.fire({
        title: 'Confidential Notes',
        text: 'What would you like to do?',
        icon: 'question',
        showDenyButton: true,
        showCancelButton: true,
        confirmButtonText: 'Write New Note',
        denyButtonText: 'View Past Notes'
    });

    if (result.isConfirmed) {
        const { value: note_text } = await Swal.fire({
            title: 'New Confidential Note',
            input: 'textarea',
            inputPlaceholder: 'Enter your private note here...',
            showCancelButton: true
        });

        if (!note_text) return;

        try {
            await apiRequest('/api/judge/notes', {
                method: 'POST',
                body: JSON.stringify({ complaint_id: currentComplaintId, note_text })
            });
            showToast('Note added.');
        } catch (err) {
            showToast(err.message || 'Failed to add note.', true);
            return;
        }
    } else if (result.isDenied) {
        // Attempt to view past notes
        try {
            const notes = await apiRequest(`/api/judge/notes/${currentComplaintId}`);
            if (notes.length === 0) {
                Swal.fire('No Notes', 'No confidential case notes found.', 'info');
            } else {
                const formatted = notes.map(n => `<b>${formatDate(n.created_at)}</b><br/>${escapeHTML(n.note_text)}`).join('<hr/>');
                Swal.fire({
                    title: 'Confidential Notes',
                    html: `<div style="text-align:left;max-height:400px;overflow-y:auto;font-size:0.9rem;">${formatted}</div>`,
                    width: '600px'
                });
            }
        } catch (err) {
            showToast('Only Judges have access to confidential notes.', true);
        }
    }
}

// ── Virtual Hearing (Jitsi Meet) ──
let jitsiApi = null;

function openVirtualHearing(caseId) {
    if (!caseId) return;
    document.getElementById('jitsi-overlay').classList.remove('hidden');
    document.getElementById('jitsi-panel').classList.remove('hidden');
    document.getElementById('jitsi-panel').style.display = 'flex';
    document.getElementById('jitsi-overlay').style.display = 'block';

    if (jitsiApi) jitsiApi.dispose();

    const domain = 'meet.jit.si';
    const options = {
        roomName: 'CCMS_Hearing_Case_' + caseId + '_JusticeConnect',
        width: '100%',
        height: '100%',
        parentNode: document.querySelector('#jitsi-container'),
        userInfo: {
            displayName: currentUser ? currentUser.username : 'Participant'
        },
        configOverwrite: { prejoinPageEnabled: false },
        interfaceConfigOverwrite: { SHOW_JITSI_WATERMARK: false }
    };
    jitsiApi = new JitsiMeetExternalAPI(domain, options);
}

function closeJitsiModal() {
    document.getElementById('jitsi-overlay').style.display = 'none';
    document.getElementById('jitsi-panel').style.display = 'none';
    document.getElementById('jitsi-overlay').classList.add('hidden');
    document.getElementById('jitsi-panel').classList.add('hidden');

    if (jitsiApi) {
        jitsiApi.dispose();
        jitsiApi = null;
    }
}

// ── In-App Notifications ──
let notifPollTimer = null;

function startNotificationPolling() {
    fetchNotifications();
    if (notifPollTimer) clearInterval(notifPollTimer);
    notifPollTimer = setInterval(fetchNotifications, 15000);
}

async function fetchNotifications() {
    try {
        const rawNotifs = await apiRequest('/api/notifications');
        const myEmail = (currentUser?.email || '').trim().toLowerCase();
        const notifications = (Array.isArray(rawNotifs) ? rawNotifs : []).filter(n =>
            !n.recipient_email || !myEmail || String(n.recipient_email).trim().toLowerCase() === myEmail
        );
        const unreadBadge = document.getElementById('unread-count');
        const notifList = document.getElementById('notif-list');

        const unreadCount = notifications.filter(n => !n.is_read).length;
        if (unreadCount > 0) {
            unreadBadge.textContent = unreadCount;
            unreadBadge.style.display = 'block';
        } else {
            unreadBadge.style.display = 'none';
        }

        if (notifications.length === 0) {
            notifList.innerHTML = '<div style="padding:15px; font-size:0.85rem; color:var(--text-muted); text-align:center;">No new notifications</div>';
            return;
        }

        notifList.innerHTML = notifications.map(n => `
            <div onclick="handleNotificationClick(${n.id}, ${n.complaint_id}, ${n.is_read})" style="padding:10px 15px; border-bottom:1px solid var(--border); cursor:pointer; background:${n.is_read ? 'transparent' : 'rgba(255, 255, 255, 0.05)'}; display:flex; justify-content:space-between; align-items:center;">
                <div style="font-size:0.85rem;">
                    <div style="font-weight:${n.is_read ? '400' : '600'}; color:var(--text-main); margin-bottom:4px;">${escapeHTML(n.message)}</div>
                    <div style="font-size:0.75rem; color:var(--text-muted);">${formatDate(n.created_at)}</div>
                </div>
                ${!n.is_read ? '<div style="width:8px; height:8px; border-radius:50%; background:red;"></div>' : ''}
            </div>
        `).join('');
    } catch (e) {
        console.warn('Failed to fetch notifications', e);
    }
}

function toggleNotifications(event) {
    if (event) event.stopPropagation();
    const dropdown = document.getElementById('notif-dropdown');
    dropdown.style.display = dropdown.style.display === 'none' ? 'block' : 'none';
}

// Close dropdown if clicking outside
document.addEventListener('click', (e) => {
    const dropdown = document.getElementById('notif-dropdown');
    const container = document.getElementById('notification-bell-container');
    if (dropdown && container && !container.contains(e.target)) {
        dropdown.style.display = 'none';
    }
});

async function handleNotificationClick(notifId, complaintId, isRead) {
    document.getElementById('notif-dropdown').style.display = 'none';

    // Mark as read if not already
    if (!isRead) {
        try {
            await apiRequest('/api/notifications/' + notifId + '/read', { method: 'PATCH' });
            fetchNotifications(); // refresh badge
        } catch (e) { console.error('Could not mark read', e); }
    }

    // Switch to complaints list and open it
    switchNav('complaints');
    setTimeout(() => {
        openDetailsInspector(complaintId);
    }, 200);
}


// ==========================================
// Judge Ongoing Case Notifications & Locking
// ==========================================
async function openJudgeNotifyModal() {
    if (!currentComplaintId) return;

    const { value: formValues } = await Swal.fire({
        title: '📣 Send Case Update / Notification',
        width: '560px',
        html:
            '<div style="text-align:left; font-size:0.88rem;">' +
            '  <label style="font-weight:600; display:block; margin-bottom:4px;">Send To:</label>' +
            '  <select id="jn-recipient" class="swal2-input" style="margin:0 0 12px; width:100%;">' +
            '    <option value="both" selected>Both (Complainant &amp; Respondent)</option>' +
            '    <option value="complainant">Complainant Only</option>' +
            '    <option value="respondent">Respondent Only</option>' +
            '  </select>' +
            '  <label style="font-weight:600; display:block; margin-bottom:4px;">Notification Type:</label>' +
            '  <select id="jn-type" class="swal2-input" style="margin:0 0 12px; width:100%;" onchange="document.getElementById(\'jn-hearing-fields\').style.display = this.value === \'Hearing Date\' ? \'block\' : \'none\';">' +
            '    <option value="Case Update">Case Update / Message</option>' +
            '    <option value="Hearing Date">Hearing Date Notice</option>' +
            '    <option value="Interim Ruling">Interim Ruling / Directive</option>' +
            '    <option value="Court Message">Official Court Message</option>' +
            '  </select>' +
            '  <div id="jn-hearing-fields" style="display:none; background:#f8fafc; padding:10px; border:1px solid #e2e8f0; border-radius:8px; margin-bottom:12px;">' +
            '    <label style="font-weight:600; display:block; margin-bottom:4px;">Hearing Date, Time &amp; Courtroom</label>' +
            '    <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:8px;">' +
            '      <input id="jn-date" type="date" class="swal2-input" style="margin:0; width:100%;" value="' + new Date().toISOString().split('T')[0] + '">' +
            '      <input id="jn-time" type="time" class="swal2-input" style="margin:0; width:100%;" value="09:30">' +
            '    </div>' +
            '    <input id="jn-courtroom" type="text" class="swal2-input" style="margin:0; width:100%;" placeholder="Courtroom / Hall (e.g. Bench 3)">' +
            '  </div>' +
            '  <label style="font-weight:600; display:block; margin-bottom:4px;">Subject (Optional)</label>' +
            '  <input id="jn-subject" type="text" class="swal2-input" style="margin:0 0 12px; width:100%;" placeholder="e.g. Document Submission Reminder">' +
            '  <label style="font-weight:600; display:block; margin-bottom:4px;">Message / Details (Required)</label>' +
            '  <textarea id="jn-message" class="swal2-textarea" style="margin:0; width:100%; height:110px;" placeholder="Enter hearing notice, ruling, or update for the parties..."></textarea>' +
            '</div>',
        focusConfirm: false,
        showCancelButton: true,
        confirmButtonText: '📨 Send Notification',
        preConfirm: () => {
            const msg = document.getElementById('jn-message').value.trim();
            if (!msg) {
                Swal.showValidationMessage('Notification message is required.');
                return false;
            }
            const type = document.getElementById('jn-type').value;
            return {
                recipient_target: document.getElementById('jn-recipient').value,
                update_type: type,
                subject: document.getElementById('jn-subject').value.trim(),
                message: msg,
                hearing_date: type === 'Hearing Date' ? document.getElementById('jn-date').value : null,
                hearing_time: type === 'Hearing Date' ? document.getElementById('jn-time').value : null,
                courtroom: type === 'Hearing Date' ? document.getElementById('jn-courtroom').value.trim() : null
            };
        }
    });

    if (!formValues) return;

    try {
        const res = await apiRequest(`/api/judge/case/${currentComplaintId}/notify`, {
            method: 'POST',
            body: JSON.stringify(formValues)
        });
        const d = res.delivery || {};
        if (formValues.recipient_target === 'both') {
            const parts = [];
            parts.push('Complainant: ' + (d.complainantInApp ? 'in-app ✓' : 'no in-app') + (d.complainantEmailSent ? ' & email ✓' : (d.complainantEmail ? ' (email failed/skipped)' : ' (no email)')));
            parts.push('Respondent: ' + (d.respondentInApp ? 'in-app ✓' : 'no in-app') + (d.respondentEmailSent ? ' & email ✓' : (d.respondentEmail ? ' (email failed/skipped)' : ' (no email)')));
            showToast('Sent to Both — ' + parts.join(' | '));
        } else {
            showToast(res.message || 'Notification sent (in-app & email)!');
        }
        await openDetailsInspector(currentComplaintId);
        await refreshDashboardData(true);
    } catch (err) {
        showToast(err.message || 'Failed to send notification.', true);
    }
}

async function openJudgeStatusModal() {
    if (!currentComplaintId) return;

    const { value: status } = await Swal.fire({
        title: '🔐 Update Case Status',
        html:
            '<p style="font-size:0.86rem; color:#475569; margin-bottom:10px;">Select the new case status. Marking a case as <strong>Closed</strong> or <strong>Completed</strong> permanently locks further edits, messaging, and notifications on this case.</p>' +
            '<select id="js-status" class="swal2-input" style="width:100%; margin:0;">' +
            '  <option value="Under Review">Under Review</option>' +
            '  <option value="In Progress">In Progress</option>' +
            '  <option value="Scheduled">Scheduled</option>' +
            '  <option value="Judgment Awaited">Judgment Awaited</option>' +
            '  <option value="Resolved">Resolved</option>' +
            '  <option value="Completed">Completed (Locks Case)</option>' +
            '  <option value="Closed">Closed (Locks Case)</option>' +
            '</select>',
        showCancelButton: true,
        confirmButtonText: 'Update Status',
        preConfirm: () => document.getElementById('js-status').value
    });

    if (!status) return;

    try {
        const res = await apiRequest(`/api/judge/case/${currentComplaintId}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status })
        });
        showToast(res.message || `Case status updated to ${status}.`);
        await openDetailsInspector(currentComplaintId);
        await refreshDashboardData(true);
    } catch (err) {
        showToast(err.message || 'Failed to update status.', true);
    }
}

// ==========================================
// User Profile Modal (with Strict Validation)
// ==========================================
async function openProfileModal() {
    try {
        const profile = await apiRequest('/api/auth/profile');
        const { value: formValues } = await Swal.fire({
            title: '👤 My Profile Settings',
            width: '480px',
            html:
                '<div id="dash-profile-form" style="text-align:left; font-size:0.85rem;">' +
                '  <label style="font-weight:600; display:block; margin-bottom:3px;">Full Name (Letters &amp; Spaces Only)</label>' +
                '  <input id="prof-full-name" type="text" data-validate="person-name" data-label="Full Name" required class="swal2-input" style="margin:0 0 10px; width:100%;" value="' + escapeHTML(profile.full_name || '') + '" placeholder="e.g. Abebe Kebede">' +
                '  <label style="font-weight:600; display:block; margin-bottom:3px;">Email Address</label>' +
                '  <input id="prof-email" type="email" data-validate="email" data-label="Email" required class="swal2-input" style="margin:0 0 10px; width:100%;" value="' + escapeHTML(profile.email || '') + '">' +
                '  <label style="font-weight:600; display:block; margin-bottom:3px;">Ethiopian Phone (10 digits: 09... or 07...)</label>' +
                '  <input id="prof-phone" type="tel" data-validate="eth-phone" data-label="Ethiopian Phone" maxlength="10" required class="swal2-input" style="margin:0 0 10px; width:100%;" value="' + escapeHTML(profile.phone || '') + '" placeholder="0911223344">' +
                '  <div style="display:grid; grid-template-columns:1.5fr 1fr; gap:8px;">' +
                '    <div>' +
                '      <label style="font-weight:600; display:block; margin-bottom:3px;">National ID # (Digits Only)</label>' +
                '      <input id="prof-nid" type="text" data-validate="numeric" data-label="National ID Number" maxlength="20" class="swal2-input" style="margin:0; width:100%;" value="' + escapeHTML(profile.national_id_number || '') + '" placeholder="Digits only">' +
                '    </div>' +
                '    <div>' +
                '      <label style="font-weight:600; display:block; margin-bottom:3px;">Age (18+)</label>' +
                '      <input id="prof-age" type="text" data-validate="numeric" data-min="18" data-max="120" data-label="Age" maxlength="3" class="swal2-input" style="margin:0; width:100%;" value="' + escapeHTML(profile.age ? String(profile.age) : '') + '" placeholder="e.g. 30">' +
                '    </div>' +
                '  </div>' +
                '</div>',
            showCancelButton: true,
            confirmButtonText: 'Save Profile',
            didOpen: () => {
                if (window.StrictValidator) window.StrictValidator.attachAll(Swal.getHtmlContainer());
            },
            preConfirm: () => {
                if (window.StrictValidator) {
                    const check = window.StrictValidator.validateContainer(Swal.getHtmlContainer());
                    if (!check.isValid) {
                        Swal.showValidationMessage(check.error);
                        return false;
                    }
                }
                return {
                    full_name: document.getElementById('prof-full-name').value.trim(),
                    email: document.getElementById('prof-email').value.trim(),
                    phone: document.getElementById('prof-phone').value.trim(),
                    national_id_number: document.getElementById('prof-nid').value.trim(),
                    age: document.getElementById('prof-age').value.trim()
                };
            }
        });

        if (!formValues) return;

        const res = await apiRequest('/api/auth/profile', {
            method: 'PUT',
            body: JSON.stringify(formValues)
        });
        if (res.user) currentUser = { ...currentUser, ...res.user };
        showToast(res.message || 'Profile updated successfully!');
    } catch (err) {
        showToast(err.message || 'Failed to update profile.', true);
    }
}
