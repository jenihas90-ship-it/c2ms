/**
 * Global Frontend Strict Input Validation & Real-Time Masking Engine.
 *
 * Supported data-validate attributes:
 *  - data-validate="eth-phone"   -> Ethiopian phone: strictly 10 digits starting with 09 or 07
 *  - data-validate="numeric"     -> Digits only (^\d+$), supports optional data-min / data-max / maxlength
 *  - data-validate="person-name" -> Letters and spaces only (no numbers or special characters)
 *  - data-validate="email"       -> Standard email format validation
 */
(function () {
    'use strict';

    const ETH_PHONE_RE = /^(09|07)\d{8}$/;
    const NUMERIC_RE = /^\d+$/;
    const NAME_RE = /^[\p{L}\s]+$/u;
    const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    const USERNAME_RE = /^[A-Za-z0-9._-]{3,40}$/;

    function getFieldLabel(el) {
        return el.getAttribute('data-label') || el.getAttribute('placeholder') || el.getAttribute('name') || 'This field';
    }

    function getOrCreateErrorEl(inputEl) {
        if (!inputEl || !inputEl.parentElement) return null;
        let errEl = null;
        const next = inputEl.nextElementSibling;
        if (next && next.classList.contains('strict-field-error')) {
            errEl = next;
        } else {
            errEl = document.createElement('div');
            errEl.className = 'strict-field-error';
            errEl.style.cssText = 'color:#dc2626; font-size:0.76rem; font-weight:600; margin-top:0.25rem; margin-bottom:0.25rem; display:none; line-height:1.35;';
            inputEl.insertAdjacentElement('afterend', errEl);
        }
        return errEl;
    }

    function showFieldError(inputEl, message) {
        const errEl = getOrCreateErrorEl(inputEl);
        inputEl.style.borderColor = '#dc2626';
        inputEl.classList.add('input-strict-error');
        if (errEl) {
            errEl.textContent = message;
            errEl.style.display = 'block';
        }
        if (typeof inputEl.setCustomValidity === 'function') {
            inputEl.setCustomValidity(message);
        }
    }

    function clearFieldError(inputEl) {
        const next = inputEl.nextElementSibling;
        if (next && next.classList.contains('strict-field-error')) {
            next.textContent = '';
            next.style.display = 'none';
        }
        inputEl.style.borderColor = '';
        inputEl.classList.remove('input-strict-error');
        if (typeof inputEl.setCustomValidity === 'function') {
            inputEl.setCustomValidity('');
        }
    }

    function maskInputValue(inputEl) {
        const type = inputEl.getAttribute('data-validate');
        const val = inputEl.value;
        if (!val) return;

        if (type === 'eth-phone') {
            let cleaned = val.replace(/\D/g, '').slice(0, 10);
            if (cleaned !== val) inputEl.value = cleaned;
        } else if (type === 'numeric') {
            const maxLen = Number(inputEl.getAttribute('maxlength')) || 30;
            let cleaned = val.replace(/\D/g, '').slice(0, maxLen);
            if (cleaned !== val) inputEl.value = cleaned;
        } else if (type === 'person-name') {
            let cleaned = val.replace(/[^\p{L}\s]/gu, '');
            if (cleaned !== val) inputEl.value = cleaned;
        }
    }

    function validateField(inputEl, { showEmptyRequired = true } = {}) {
        if (!inputEl || inputEl.disabled) return { valid: true, error: null };

        const type = inputEl.getAttribute('data-validate');
        const required = inputEl.hasAttribute('required') || inputEl.getAttribute('data-required') === 'true';
        const label = getFieldLabel(inputEl);
        const raw = inputEl.value || '';
        const trimmed = raw.trim();

        if (!type) {
            clearFieldError(inputEl);
            return { valid: true, error: null };
        }

        if (trimmed === '') {
            if (required && showEmptyRequired) {
                const msg = `${label} is required.`;
                showFieldError(inputEl, msg);
                return { valid: false, error: msg };
            }
            clearFieldError(inputEl);
            return { valid: true, error: null };
        }

        if (type === 'eth-phone') {
            if (/\D/.test(trimmed)) {
                const msg = 'Phone number must contain digits only (0-9).';
                showFieldError(inputEl, msg);
                return { valid: false, error: msg };
            }
            if (trimmed.length !== 10) {
                const msg = 'Ethiopian phone number must be strictly 10 digits (e.g. 0911223344).';
                showFieldError(inputEl, msg);
                return { valid: false, error: msg };
            }
            if (!ETH_PHONE_RE.test(trimmed)) {
                const msg = 'Ethiopian phone number must start with 09 or 07.';
                showFieldError(inputEl, msg);
                return { valid: false, error: msg };
            }
        } else if (type === 'numeric') {
            if (!NUMERIC_RE.test(trimmed)) {
                const msg = `${label} must contain digits only (no letters or symbols).`;
                showFieldError(inputEl, msg);
                return { valid: false, error: msg };
            }
            const num = Number(trimmed);
            const minAttr = inputEl.getAttribute('data-min');
            const maxAttr = inputEl.getAttribute('data-max');
            if (minAttr !== null && num < Number(minAttr)) {
                const msg = `${label} must be at least ${minAttr}.`;
                showFieldError(inputEl, msg);
                return { valid: false, error: msg };
            }
            if (maxAttr !== null && num > Number(maxAttr)) {
                const msg = `${label} must be at most ${maxAttr}.`;
                showFieldError(inputEl, msg);
                return { valid: false, error: msg };
            }
        } else if (type === 'person-name') {
            if (!NAME_RE.test(trimmed)) {
                const msg = `${label} must contain letters and spaces only (no numbers or symbols).`;
                showFieldError(inputEl, msg);
                return { valid: false, error: msg };
            }
            if (trimmed.length < 2) {
                const msg = `${label} must be at least 2 characters long.`;
                showFieldError(inputEl, msg);
                return { valid: false, error: msg };
            }
        } else if (type === 'email') {
            if (!EMAIL_RE.test(trimmed)) {
                const msg = 'Please enter a valid email address (e.g. name@example.com).';
                showFieldError(inputEl, msg);
                return { valid: false, error: msg };
            }
        } else if (type === 'username') {
            if (!USERNAME_RE.test(trimmed)) {
                const msg = 'Username must be 3–40 characters and use only letters, digits, dots, underscores, or hyphens.';
                showFieldError(inputEl, msg);
                return { valid: false, error: msg };
            }
        } else if (type === 'password') {
            const pwErrors = [];
            if (raw.length < 8) pwErrors.push('at least 8 characters');
            if (!/[a-z]/.test(raw)) pwErrors.push('at least 1 lowercase letter');
            if (!/[^A-Za-z0-9\s]/.test(raw)) pwErrors.push('at least 1 special character (!@#$%^&*)');
            if (pwErrors.length > 0) {
                const msg = `Password must include ${pwErrors.join(', ')}.`;
                showFieldError(inputEl, msg);
                return { valid: false, error: msg };
            }
        }

        clearFieldError(inputEl);
        return { valid: true, error: null };
    }

    function attachField(inputEl) {
        if (!inputEl || inputEl._strictAttached) return;
        inputEl._strictAttached = true;

        const type = inputEl.getAttribute('data-validate');
        if (type === 'eth-phone') {
            // Remove maxlength=10 so pasted phone numbers with leading/trailing spaces are trimmed before 10-digit slicing
            inputEl.removeAttribute('maxlength');
            inputEl.setAttribute('inputmode', 'numeric');
        } else if (type === 'numeric') {
            inputEl.setAttribute('inputmode', 'numeric');
        }

        // Prevent invalid keypress characters immediately before insertion
        inputEl.addEventListener('keydown', (e) => {
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            const allowedKeys = ['Backspace', 'Delete', 'Tab', 'Escape', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
            if (allowedKeys.includes(e.key)) return;

            if (type === 'eth-phone') {
                if (!/^\d$/.test(e.key)) {
                    e.preventDefault();
                    showFieldError(inputEl, 'Digits only (0-9). Letters and symbols are blocked.');
                    return;
                }
                const hasSelection = inputEl.selectionStart !== inputEl.selectionEnd;
                const currentDigits = (inputEl.value || '').replace(/\D/g, '');
                if (!hasSelection && currentDigits.length >= 10) {
                    e.preventDefault();
                    showFieldError(inputEl, 'Ethiopian phone number must be strictly 10 digits (09 or 07 + 8 digits).');
                }
            } else if (type === 'numeric') {
                if (!/^\d$/.test(e.key)) {
                    e.preventDefault();
                    showFieldError(inputEl, `${getFieldLabel(inputEl)} accepts digits only.`);
                }
            } else if (type === 'person-name') {
                if (e.key.length === 1 && !/^[\p{L}\s]$/u.test(e.key)) {
                    e.preventDefault();
                    showFieldError(inputEl, `${getFieldLabel(inputEl)} allows letters and spaces only.`);
                }
            }
        });

        inputEl.addEventListener('input', () => {
            const before = inputEl.value;
            maskInputValue(inputEl);
            if (before !== inputEl.value) {
                if (type === 'eth-phone') {
                    // Only show error when non-space invalid characters or extra digits were stripped
                    if (before.replace(/\s+/g, '') !== inputEl.value) {
                        showFieldError(inputEl, 'Only digits (0-9) up to 10 characters are allowed.');
                        return;
                    }
                } else if (type === 'numeric') {
                    if (before.replace(/\s+/g, '') !== inputEl.value) {
                        showFieldError(inputEl, `${getFieldLabel(inputEl)} accepts digits only.`);
                        return;
                    }
                } else if (type === 'person-name') {
                    showFieldError(inputEl, `${getFieldLabel(inputEl)} allows letters and spaces only.`);
                    return;
                }
            }
            validateField(inputEl, { showEmptyRequired: false });
        });

        inputEl.addEventListener('blur', () => {
            if (type === 'email' || type === 'username' || type === 'eth-phone' || type === 'numeric') {
                const trimmed = (inputEl.value || '').trim();
                if (trimmed !== inputEl.value) inputEl.value = trimmed;
            }
            maskInputValue(inputEl);
            validateField(inputEl, { showEmptyRequired: true });
        });
    }

    function validateContainer(containerOrSelector) {
        const container = typeof containerOrSelector === 'string'
            ? document.querySelector(containerOrSelector)
            : containerOrSelector;
        if (!container) return { isValid: true, firstInvalid: null, error: null };

        const fields = container.querySelectorAll('[data-validate]');
        let isValid = true;
        let firstInvalid = null;
        let firstError = null;

        fields.forEach((field) => {
            maskInputValue(field);
            const res = validateField(field, { showEmptyRequired: true });
            if (!res.valid && isValid) {
                isValid = false;
                firstInvalid = field;
                firstError = res.error;
            }
        });

        return { isValid, firstInvalid, error: firstError };
    }

    function attachAll(root = document) {
        root.querySelectorAll('[data-validate]').forEach(attachField);
    }

    document.addEventListener('DOMContentLoaded', () => {
        attachAll(document);
        if (window.MutationObserver) {
            const obs = new MutationObserver((mutations) => {
                mutations.forEach((m) => {
                    m.addedNodes.forEach((node) => {
                        if (node.nodeType === 1) {
                            if (node.hasAttribute && node.hasAttribute('data-validate')) attachField(node);
                            if (node.querySelectorAll) attachAll(node);
                        }
                    });
                });
            });
            obs.observe(document.body, { childList: true, subtree: true });
        }
    });

    window.StrictValidator = {
        ETH_PHONE_RE,
        NUMERIC_RE,
        NAME_RE,
        EMAIL_RE,
        attachField,
        attachAll,
        validateField,
        validateContainer,
        showFieldError,
        clearFieldError
    };
})();
