/**
 * Centralized strict input validation helpers for backend API routes.
 */

const ETHIOPIAN_PHONE_REGEX = /^(09|07)\d{8}$/;
const NUMERIC_ONLY_REGEX = /^\d+$/;
const PERSON_NAME_REGEX = /^[\p{L}\s]+$/u;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const USERNAME_REGEX = /^[A-Za-z0-9._-]{3,40}$/;

function isEmpty(val) {
  return val === undefined || val === null || String(val).trim() === '';
}

function validateEthiopianPhone(value, { required = false, fieldName = 'Phone number' } = {}) {
  if (isEmpty(value)) {
    return required
      ? { valid: false, error: `${fieldName} is required.` }
      : { valid: true, error: null, value: null };
  }
  const str = String(value).trim();
  if (/\D/.test(str)) {
    return { valid: false, error: `${fieldName} must contain digits only (no letters, spaces, or symbols).` };
  }
  if (str.length !== 10) {
    return { valid: false, error: `${fieldName} must be strictly 10 digits long.` };
  }
  if (!ETHIOPIAN_PHONE_REGEX.test(str)) {
    return { valid: false, error: `${fieldName} must be a valid Ethiopian phone number starting with 09 or 07.` };
  }
  return { valid: true, error: null, value: str };
}

function validateNumericOnly(value, { required = false, fieldName = 'Field', min = null, max = null } = {}) {
  if (isEmpty(value)) {
    return required
      ? { valid: false, error: `${fieldName} is required.` }
      : { valid: true, error: null, value: null };
  }
  const str = String(value).trim();
  if (!NUMERIC_ONLY_REGEX.test(str)) {
    return { valid: false, error: `${fieldName} must contain digits only (no letters or special symbols).` };
  }
  const num = Number(str);
  if (min !== null && num < min) {
    return { valid: false, error: `${fieldName} must be at least ${min}.` };
  }
  if (max !== null && num > max) {
    return { valid: false, error: `${fieldName} must be at most ${max}.` };
  }
  return { valid: true, error: null, value: str };
}

function validatePersonName(value, { required = false, fieldName = 'Name' } = {}) {
  if (isEmpty(value)) {
    return required
      ? { valid: false, error: `${fieldName} is required.` }
      : { valid: true, error: null, value: null };
  }
  const str = String(value).trim().replace(/\s+/g, ' ');
  if (!PERSON_NAME_REGEX.test(str)) {
    return { valid: false, error: `${fieldName} must contain letters and spaces only (no numbers or special characters).` };
  }
  if (str.length < 2) {
    return { valid: false, error: `${fieldName} must be at least 2 characters long.` };
  }
  return { valid: true, error: null, value: str };
}

function validateEmail(value, { required = false, fieldName = 'Email' } = {}) {
  if (isEmpty(value)) {
    return required
      ? { valid: false, error: `${fieldName} is required.` }
      : { valid: true, error: null, value: null };
  }
  const str = String(value).trim().toLowerCase();
  if (!EMAIL_REGEX.test(str)) {
    return { valid: false, error: `Please enter a valid ${fieldName.toLowerCase()} address.` };
  }
  return { valid: true, error: null, value: str };
}

function validateUsername(value, { required = true } = {}) {
  if (isEmpty(value)) {
    return required
      ? { valid: false, error: 'Username is required.' }
      : { valid: true, error: null, value: null };
  }
  const str = String(value).trim();
  if (!USERNAME_REGEX.test(str)) {
    return { valid: false, error: 'Username must be 3–40 characters and use only letters, digits, dots, underscores, or hyphens.' };
  }
  return { valid: true, error: null, value: str };
}

function validatePassword(value, { required = true } = {}) {
  if (isEmpty(value)) {
    return required
      ? { valid: false, error: 'Password is required.' }
      : { valid: true, error: null };
  }
  const str = String(value);
  const errors = [];
  if (str.length < 8) errors.push('at least 8 characters');
  if (!/[a-z]/.test(str)) errors.push('at least 1 lowercase letter');
  if (!/[^A-Za-z0-9\s]/.test(str)) errors.push('at least 1 special character');
  if (errors.length > 0) {
    return { valid: false, error: `Password must include ${errors.join(', ')}.` };
  }
  return { valid: true, error: null };
}

module.exports = {
  ETHIOPIAN_PHONE_REGEX,
  NUMERIC_ONLY_REGEX,
  PERSON_NAME_REGEX,
  EMAIL_REGEX,
  USERNAME_REGEX,
  validateEthiopianPhone,
  validateNumericOnly,
  validatePersonName,
  validateEmail,
  validateUsername,
  validatePassword
};
