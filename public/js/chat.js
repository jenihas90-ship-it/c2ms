let currentChatComplaintId = null;
let currentUser = null;
let chatPollInterval = null;
let lastRenderedCount = -1;
let lastRenderedLastId = null;
let isSendingChat = false;

function formatUserRoleLabel(role) {
    const upper = String(role || '').toUpperCase().trim();
    const labels = {
        ADMIN: 'System Administrator',
        CLERK: 'Registry Clerk',
        JUDGE: 'Honorable Judge',
        RESPONDENT: 'Respondent',
        CITIZEN: 'Citizen',
        COMPLAINANT: 'Citizen'
    };
    return labels[upper] || 'Citizen';
}

function getRoleAvatar(role) {
    const upper = String(role || '').toUpperCase().trim();
    const icons = {
        ADMIN: '🛠️',
        CLERK: '📝',
        JUDGE: '⚖️',
        RESPONDENT: '🛡️',
        CITIZEN: '🧑',
        COMPLAINANT: '🧑'
    };
    return icons[upper] || '👤';
}

function getShortRoleBadge(role) {
    const upper = String(role || '').toUpperCase().trim();
    const shortLabels = {
        ADMIN: 'Admin',
        CLERK: 'Registry Clerk',
        JUDGE: 'Judge',
        RESPONDENT: 'Respondent',
        CITIZEN: 'Citizen',
        COMPLAINANT: 'Citizen'
    };
    return shortLabels[upper] || role || 'Member';
}

function renderSidebarProfile(user) {
    if (!user) return;
    const usernameEl = document.getElementById('sidebar-username');
    const roleEl = document.getElementById('sidebar-role');
    const avatarEl = document.getElementById('sidebar-avatar');
    const compNavEl = document.getElementById('chat-nav-complaints');
    const headingEl = document.getElementById('chat-tickets-heading');
    const subEl = document.getElementById('chat-tickets-subtitle');

    const upperRole = String(user.role || '').toUpperCase().trim();
    const displayName = (user.full_name && user.full_name.trim()) || user.username || user.email || 'User';

    if (usernameEl) usernameEl.textContent = displayName;
    if (roleEl) roleEl.textContent = formatUserRoleLabel(upperRole);
    if (avatarEl) {
        avatarEl.textContent = getRoleAvatar(upperRole);
        if (['ADMIN', 'CLERK', 'JUDGE'].includes(upperRole)) {
            avatarEl.classList.add('admin-user');
        } else {
            avatarEl.classList.remove('admin-user');
        }
    }

    if (compNavEl) {
        if (upperRole === 'RESPONDENT') {
            compNavEl.innerHTML = '<span>📁</span> My Cases';
        } else {
            compNavEl.innerHTML = '<span>📁</span> Complaints';
        }
    }

    const isStaff = ['ADMIN', 'CLERK', 'JUDGE'].includes(upperRole);
    if (headingEl) headingEl.textContent = isStaff ? 'My Tickets (All Active Cases)' : 'My Tickets';
    if (subEl) {
        subEl.textContent = isStaff
            ? 'Click any active ticket to view history and reply directly.'
            : 'Select a ticket to open the conversation.';
    }
}

function goBackToPortal() {
    const upperRole = String(currentUser?.role || '').toUpperCase().trim();
    window.location.href = upperRole === 'RESPONDENT' ? '/respondent.html' : '/dashboard.html';
}

function setChatComposerEnabled(enabled, placeholderText) {
    const input = document.getElementById('chat-message-input');
    const btn = document.getElementById('chat-send-btn');
    if (input) {
        input.disabled = !enabled;
        input.placeholder = placeholderText || (enabled ? 'Write your message and press Send (or Enter)...' : 'Select a ticket first to write a message...');
    }
    if (btn) {
        btn.disabled = !enabled;
    }
}

function getStatusBadgeClass(status) {
    if (status === 'Resolved' || status === 'Completed') return 'status-resolved-badge';
    if (status === 'In Progress' || status === 'Under Review' || status === 'Scheduled') return 'status-progress-badge';
    if (status === 'Rejected') return 'status-rejected-badge';
    return 'status-pending-badge';
}

window.addEventListener('DOMContentLoaded', async () => {
    // 1. Hydrate user profile immediately from storage so sidebar never stalls on "Loading... MEMBER"
    const cached = (typeof getCachedSessionUser === 'function') ? getCachedSessionUser() : null;
    if (cached) {
        currentUser = cached;
        renderSidebarProfile(cached);
    }

    // 2. Attach form & keyboard handlers right away
    const form = document.getElementById('chat-form');
    if (form) form.addEventListener('submit', handleChatSubmit);

    const input = document.getElementById('chat-message-input');
    if (input) {
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (!input.disabled && !isSendingChat) {
                    handleChatSubmit(e);
                }
            }
        });
    }

    // 3. Verify active session with backend & refresh sidebar profile
    const verifiedUser = await checkAuthSession(false);
    if (!verifiedUser) return;

    currentUser = verifiedUser;
    renderSidebarProfile(verifiedUser);

    // 4. Load accessible tickets for this user's role
    await loadChatTickets();
});

async function loadChatTickets(preserveSelection = true) {
    const listContainer = document.getElementById('chat-ticket-list');
    if (!listContainer) return;

    if (!preserveSelection || listContainer.children.length === 0) {
        listContainer.innerHTML = '<div class="empty-list-msg">Loading tickets...</div>';
    }

    try {
        const tickets = await apiRequest('/api/chat/tickets');
        if (!tickets || tickets.length === 0) {
            const upperRole = String(currentUser?.role || '').toUpperCase();
            const emptyMsg = upperRole === 'RESPONDENT'
                ? 'No verified cases matched to your account yet.'
                : 'You have no active case tickets yet.';
            listContainer.innerHTML = `<div class="empty-list-msg">${emptyMsg}</div>`;
            return;
        }

        const upperRole = String(currentUser?.role || '').toUpperCase();
        const isStaff = ['ADMIN', 'CLERK', 'JUDGE'].includes(upperRole);

        listContainer.innerHTML = '';
        tickets.forEach(ticket => {
            const item = document.createElement('button');
            item.type = 'button';
            item.dataset.ticketId = String(ticket.id);
            item.className = `chat-ticket-item${Number(currentChatComplaintId) === Number(ticket.id) ? ' active' : ''}`;

            const msgCount = Number(ticket.message_count || 0);
            const showUnreadBadge = ticket.needs_reply || (isStaff && ticket.has_unread_indicator);
            const unreadPill = showUnreadBadge
                ? '<span class="chat-unread-pill">New Message</span>'
                : (msgCount > 0 ? `<span class="chat-count-pill">💬 ${msgCount}</span>` : '');

            const previewHtml = ticket.last_message
                ? `<div class="chat-ticket-preview"><strong>${escapeHTML(ticket.last_sender_name || '')}:</strong> ${escapeHTML(ticket.last_message.slice(0, 64))}${ticket.last_message.length > 64 ? '…' : ''}</div>`
                : '';

            item.innerHTML = `
                <div class="chat-ticket-summary">
                    <span class="ticket-id">#${ticket.id}</span>
                    <span class="ticket-title">${escapeHTML(ticket.title)}</span>
                    ${unreadPill}
                </div>
                ${previewHtml}
                <div class="ticket-meta">
                    <span class="status-badge ${getStatusBadgeClass(ticket.status)}">${escapeHTML(ticket.status)}</span>
                    <span class="priority-pill ${ticket.priority === 'Low' ? 'prio-low-badge' : ticket.priority === 'High' || ticket.priority === 'Urgent' ? 'prio-high-badge' : 'prio-med-badge'}">${escapeHTML(ticket.priority || 'Medium')}</span>
                </div>
            `;
            item.onclick = () => selectChatTicket(ticket.id, ticket.title, ticket.status);
            listContainer.appendChild(item);
        });
    } catch (err) {
        console.error('Failed to load chat tickets:', err);
        listContainer.innerHTML = `<div class="empty-list-msg">${escapeHTML(err.message || 'Unable to load chat tickets.')}</div>`;
    }
}

async function selectChatTicket(id, title, status) {
    currentChatComplaintId = Number(id);
    lastRenderedCount = -1;
    lastRenderedLastId = null;

    // Highlight active ticket in sidebar
    document.querySelectorAll('.chat-ticket-item').forEach(btn => {
        btn.classList.toggle('active', Number(btn.dataset.ticketId) === currentChatComplaintId);
    });

    const titleEl = document.getElementById('chat-title');
    const subtitleEl = document.getElementById('chat-subtitle');
    const statusPill = document.getElementById('chat-status-pill');
    const livePill = document.getElementById('chat-live-indicator');

    if (titleEl) titleEl.textContent = `Ticket #${id}`;
    if (subtitleEl) subtitleEl.textContent = title;
    if (statusPill) {
        statusPill.textContent = status;
        statusPill.className = `status-badge ${getStatusBadgeClass(status)}`;
    }
    if (livePill) livePill.classList.remove('hidden');

    // Enable input box & Send button immediately when ticket is selected
    setChatComposerEnabled(true, `Write a message on Ticket #${id}...`);
    const input = document.getElementById('chat-message-input');
    if (input) input.focus();

    await refreshChatMessages(true);
    startChatPolling();
}

async function refreshChatMessages(forceScroll = false) {
    const messagesContainer = document.getElementById('chat-messages');
    if (!messagesContainer) return;

    if (!currentChatComplaintId) {
        messagesContainer.innerHTML = '<div class="empty-list-msg">Select a ticket to see messages.</div>';
        return;
    }

    try {
        const data = await apiRequest(`/api/chat/tickets/${currentChatComplaintId}/messages`);
        if (data.ticket) {
            const statusPill = document.getElementById('chat-status-pill');
            if (statusPill) {
                statusPill.textContent = data.ticket.status;
                statusPill.className = `status-badge ${getStatusBadgeClass(data.ticket.status)}`;
            }
        }

        const messages = data.messages || [];
        const lastId = messages.length > 0 ? Number(messages[messages.length - 1].id) : null;

        if (!forceScroll && messages.length === lastRenderedCount && lastId === lastRenderedLastId) {
            return;
        }
        lastRenderedCount = messages.length;
        lastRenderedLastId = lastId;

        if (messages.length === 0) {
            messagesContainer.innerHTML = '<div class="empty-list-msg">No messages yet. Type below to start the conversation.</div>';
            return;
        }

        const fragment = document.createDocumentFragment();
        const myId = Number(currentUser?.id || 0);

        messages.forEach(msg => {
            const isMine = myId > 0 && Number(msg.sender_id) === myId;
            const upperSenderRole = String(msg.sender_role || '').toUpperCase();
            const isStaffSender = ['ADMIN', 'CLERK', 'JUDGE'].includes(upperSenderRole);

            const bubble = document.createElement('div');
            bubble.className = `chat-message-bubble ${isMine ? 'chat-message-user' : (isStaffSender ? 'chat-message-admin' : 'chat-message-other')}`;

            const roleLabel = msg.role_label || getShortRoleBadge(upperSenderRole);
            const roleClass = `chat-role-tag role-${upperSenderRole.toLowerCase()}`;

            bubble.innerHTML = `
                <div class="chat-message-header">
                    <span class="chat-sender-meta">
                        <strong>${escapeHTML(msg.sender_name || 'User')}</strong>
                        <span class="${roleClass}">${escapeHTML(roleLabel)}</span>
                    </span>
                    <span class="chat-msg-time">${formatDate(msg.created_at)}</span>
                </div>
                <div class="chat-message-body">${escapeHTML(msg.message)}</div>
            `;
            fragment.appendChild(bubble);
        });

        messagesContainer.innerHTML = '';
        messagesContainer.appendChild(fragment);
        messagesContainer.scrollTop = messagesContainer.scrollHeight;
    } catch (err) {
        console.error('Failed to load chat messages:', err);
        messagesContainer.innerHTML = `<div class="empty-list-msg">${escapeHTML(err.message || 'Failed to load chat messages.')}</div>`;
    }
}

async function handleChatSubmit(event) {
    event.preventDefault();
    if (!currentChatComplaintId) {
        showToast('Please select a ticket before sending a message.', true);
        return;
    }
    if (isSendingChat) return;

    const input = document.getElementById('chat-message-input');
    const sendBtn = document.getElementById('chat-send-btn');
    const message = input ? input.value.trim() : '';
    if (!message) return;

    isSendingChat = true;
    if (sendBtn) {
        sendBtn.disabled = true;
        sendBtn.textContent = 'Sending...';
    }

    try {
        await apiRequest(`/api/chat/tickets/${currentChatComplaintId}/messages`, {
            method: 'POST',
            body: JSON.stringify({ message })
        });
        input.value = '';
        await Promise.all([refreshChatMessages(true), loadChatTickets(true)]);
        input.focus();
    } catch (err) {
        showToast(err.message || 'Failed to send chat message', true);
    } finally {
        isSendingChat = false;
        if (sendBtn) {
            sendBtn.disabled = !currentChatComplaintId;
            sendBtn.textContent = 'Send';
        }
    }
}

function startChatPolling() {
    stopChatPolling();
    if (!currentChatComplaintId) return;
    chatPollInterval = setInterval(async () => {
        await refreshChatMessages(false);
        await loadChatTickets(true);
    }, 5000);
}

function stopChatPolling() {
    if (chatPollInterval) {
        clearInterval(chatPollInterval);
        chatPollInterval = null;
    }
}

window.addEventListener('beforeunload', stopChatPolling);

async function handleLogout() {
    stopChatPolling();
    if (typeof clearCachedSessionUser === 'function') {
        clearCachedSessionUser();
    }
    try {
        await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch (_) { }
    window.location.href = '/';
}
