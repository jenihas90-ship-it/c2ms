// Check auth on load
document.addEventListener('DOMContentLoaded', async () => {
    const user = await checkAuthSession(true);
    if (user) {
        const ctaBtns = document.querySelectorAll('.nav-cta');
        ctaBtns.forEach(btn => {
            btn.textContent = 'Go to Dashboard →';
            btn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (user.role === 'RESPONDENT') {
                    window.location.href = '/respondent.html';
                } else {
                    window.location.href = '/dashboard.html';
                }
            };
        });
    }
});

// Toggle between sign-in and registration forms
function switchTab(tab) {
    const tabLogin = document.getElementById('tab-login');
    const tabRegister = document.getElementById('tab-register');
    const loginForm = document.getElementById('login-form');
    const registerForm = document.getElementById('register-form');

    if (tab === 'login') {
        tabLogin.classList.add('active');
        tabRegister.classList.remove('active');
        loginForm.classList.remove('hidden');
        registerForm.classList.add('hidden');
    } else {
        tabLogin.classList.remove('active');
        tabRegister.classList.add('active');
        loginForm.classList.add('hidden');
        registerForm.classList.remove('hidden');
    }
}

// Prefill helper buttons for easy demo testing
function fillCreds(username, password) {
    document.getElementById('login-identifier').value = username;
    document.getElementById('login-password').value = password;
    showToast(`Prefilled credentials for: ${username}`);
}

// Handle Login Form Submit
async function handleLogin(event) {
    event.preventDefault();

    const loginIdentifier = document.getElementById('login-identifier').value;
    const password = document.getElementById('login-password').value;
    const submitBtn = event.target.querySelector('button[type="submit"]');

    try {
        submitBtn.disabled = true;
        submitBtn.classList.add('loading');

        const response = await apiRequest('/api/auth/login', {
            method: 'POST',
            body: JSON.stringify({ loginIdentifier, password, portal: 'main' })
        });

        showAuthFeedback('Logged in successfully! Redirecting...', false);
        setTimeout(() => {
            window.location.href = response.redirectUrl || '/dashboard.html';
        }, 1000);
    } catch (error) {
        const msg = error.message || 'Login failed. Please try again.';
        showAuthFeedback(msg, true);
        if (error.status === 403 && msg.toLowerCase().includes('respondent portal')) {
            setTimeout(() => {
                window.location.href = '/respondent.html';
            }, 2200);
        }
    } finally {
        submitBtn.disabled = false;
        submitBtn.classList.remove('loading');
    }
}

// Validate strong password policy: >= 8 chars, >= 1 lowercase, >= 1 special char
function validateStrongPassword(password) {
    const errors = [];
    if (!password || password.length < 8) errors.push('at least 8 characters');
    if (!/[a-z]/.test(password || '')) errors.push('at least 1 lowercase letter');
    if (!/[^A-Za-z0-9\s]/.test(password || '')) errors.push('at least 1 special character (e.g. !@#$%)');
    return errors;
}

function showAuthFeedback(message, isError = false) {
    showToast(message, isError);
    const cardToast = document.getElementById('card-toast');
    if (cardToast) {
        cardToast.textContent = message;
        cardToast.className = 'toast-card ' + (isError ? 'error' : 'success');
    }
}

function updateRegPasswordChecklist(password) {
    const setRule = (id, passed) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.style.color = passed ? '#15803d' : '#64748b';
        el.style.fontWeight = passed ? '600' : '400';
        const icon = el.querySelector('.pw-icon');
        if (icon) icon.textContent = passed ? '✓' : '○';
    };
    setRule('pw-rule-len', (password || '').length >= 8);
    setRule('pw-rule-lower', /[a-z]/.test(password || ''));
    setRule('pw-rule-special', /[^A-Za-z0-9\s]/.test(password || ''));
}

// Handle Registration Form Submit
async function handleRegister(event) {
    event.preventDefault();

    if (window.StrictValidator) {
        const check = window.StrictValidator.validateContainer('#register-form');
        if (!check.isValid) {
            if (check.firstInvalid) check.firstInvalid.focus();
            showAuthFeedback(check.error || 'Please correct the highlighted fields.', true);
            return;
        }
    }

    const full_name = document.getElementById('reg-full-name')?.value?.trim() || '';
    const username = document.getElementById('reg-username').value.trim();
    const email = document.getElementById('reg-email').value.trim();
    const phone = document.getElementById('reg-phone')?.value?.trim() || '';
    const national_id_number = document.getElementById('reg-nid')?.value?.trim() || '';
    const password = document.getElementById('reg-password').value;
    const role = document.getElementById('reg-role').value;
    const submitBtn = event.target.querySelector('button[type="submit"]');

    const pwErrors = validateStrongPassword(password);
    if (pwErrors.length > 0) {
        showAuthFeedback('Password must include ' + pwErrors.join(', ') + '.', true);
        return;
    }

    try {
        submitBtn.disabled = true;
        submitBtn.classList.add('loading');

        const response = await apiRequest('/api/auth/register', {
            method: 'POST',
            body: JSON.stringify({
                username,
                email,
                password,
                role,
                full_name,
                phone,
                national_id_number,
                portal: 'main'
            })
        });

        showAuthFeedback('Registration successful! Redirecting…', false);

        // Auto-login: server has already set the session, redirect directly
        setTimeout(() => {
            window.location.href = response.redirectUrl || '/dashboard.html';
        }, 1000);

    } catch (error) {
        showAuthFeedback(error.message || 'Registration failed. Try again.', true);
    } finally {
        submitBtn.disabled = false;
        submitBtn.classList.remove('loading');
    }
}
