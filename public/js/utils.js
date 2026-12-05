// UI Toast helper
function showToast(message, isError = false) {
    const toast = document.getElementById('toast');
    if (!toast) return;

    toast.textContent = message;
    toast.className = 'toast'; // reset classes
    if (isError) {
        toast.classList.add('error');
    } else {
        toast.classList.add('success');
    }

    toast.classList.remove('hidden');

    // Fade in animation trigger
    setTimeout(() => {
        toast.classList.add('visible');
    }, 10);

    // Auto hide after 4 seconds
    setTimeout(() => {
        toast.classList.remove('visible');
        setTimeout(() => {
            toast.classList.add('hidden');
        }, 300);
    }, 4000);
}

function escapeHTML(str) {
    if (!str) return '';
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

// Format SQLite timestamps to friendly text
function formatDate(dateString) {
    if (!dateString) return 'N/A';
    const date = new Date(dateString);
    if (isNaN(date.getTime())) return dateString;

    return date.toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });
}

// API request helper wrapper with JSON parsing
async function apiRequest(url, options = {}) {
    const defaultHeaders = {
        'Content-Type': 'application/json'
    };

    // If body is FormData (e.g. file uploads), let browser set content-type with Boundary limits
    if (options.body && options.body instanceof FormData) {
        options.headers = options.headers || {};
        // Ensure no Content-Type is forced when sending FormData
        if (options.headers['Content-Type']) delete options.headers['Content-Type'];
    } else {
        options.headers = { ...defaultHeaders, ...options.headers };
    }

    // Include credentials so same-origin cookies (sessions) are sent
    options.credentials = options.credentials || 'include';
    options.cache = 'no-store';

    try {
        const response = await fetch(url, options);

        // Be resilient to non-JSON responses (HTML error pages, redirects)
        const contentType = response.headers.get('content-type') || '';
        let data;
        if (contentType.includes('application/json')) {
            data = await response.json();
        } else {
            data = await response.text();
        }

        const looksLikeHtml = typeof data === 'string' && /<(!DOCTYPE|html|head|body)/i.test(data);

        if (!response.ok) {
            let errMsg;
            if (looksLikeHtml) {
                if (response.status === 413) {
                    errMsg = 'Uploaded files are too large (max 4 MB total). Please use smaller files or images.';
                } else if (response.status === 401) {
                    errMsg = 'Your session has expired. Please sign in again.';
                } else if (response.status === 504 || response.status === 502) {
                    errMsg = 'Server timed out while processing your request. Please try again.';
                } else {
                    errMsg = `Server error (HTTP ${response.status}). Please refresh and try again.`;
                }
            } else {
                errMsg = typeof data === 'string' ? data : (data.error || JSON.stringify(data));
            }
            const err = new Error(errMsg || 'Server request failed');
            err.status = response.status;
            if (data && typeof data === 'object') {
                err.data = data;
                if (data.fieldErrors) err.fieldErrors = data.fieldErrors;
            }
            throw err;
        }

        if (looksLikeHtml) {
            const err = new Error('Unexpected HTML response from server. Please refresh and sign in again.');
            err.status = response.status;
            throw err;
        }

        return data;
    } catch (error) {
        console.error('API Error details:', error);
        throw error;
    }
}

// Session user cache helpers (cuts redundant auth waterfalls on page load)
function getCachedSessionUser() {
    try {
        const raw = sessionStorage.getItem('cms_user') || localStorage.getItem('cms_user');
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return (parsed && parsed.id && parsed.role) ? parsed : null;
    } catch (_) {
        return null;
    }
}

function setCachedSessionUser(user) {
    try {
        if (user && user.id) {
            const payload = JSON.stringify(user);
            sessionStorage.setItem('cms_user', payload);
            localStorage.setItem('cms_user', payload);
        }
    } catch (_) { }
}

function clearCachedSessionUser() {
    try {
        sessionStorage.removeItem('cms_user');
        localStorage.removeItem('cms_user');
    } catch (_) { }
}

// Global active session validation
async function checkAuthSession(isAuthPage = false) {
    try {
        const data = await apiRequest('/api/auth/me');
        if (data.loggedIn && data.user) {
            setCachedSessionUser(data.user);
            return data.user;
        } else {
            clearCachedSessionUser();
            if (!isAuthPage) {
                // Logged out user hitting protected page -> redirect to login.
                // Use replace() so the protected page is removed from history.
                window.location.replace('/?login=true');
            }
            return null;
        }
    } catch (error) {
        if (!isAuthPage) {
            clearCachedSessionUser();
            window.location.replace('/?login=true');
        }
        return null;
    }
}
