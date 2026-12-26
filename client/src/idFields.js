// Checks and helpers for the ID fields (GSTIN, PAN, phone, IFSC, HSN) shared by the forms. The messages come from
// shared/validate.js, the same rules the server applies.
import {
  checkGstin, checkPan, checkPhone, checkIfsc, checkHsn, checkName, checkUsername, checkPassword, compactId, fromGstin,
} from '../../shared/validate.js';

export const optionalGstin = (g) => (compactId(g) === '' ? null : checkGstin(g));

export const SHOP_CHECKS = {
  name: checkName, gstin: optionalGstin, pan: checkPan, phone: checkPhone, bankIfsc: checkIfsc,
  ownerName: checkName, ownerUsername: checkUsername, ownerPassword: (p) => checkPassword(p),
};
export const CUSTOMER_CHECKS = { name: checkName, gstin: checkGstin, phone: checkPhone };
export const PRODUCT_CHECKS = { hsn: checkHsn };
export const STAFF_CHECKS = { name: checkName, username: checkUsername, password: (p) => checkPassword(p) };

/**
 * GSTIN input handler: upper case as typed, and once the GSTIN is well formed, the state (and the PAN, when it is
 * empty or was filled in from an earlier GSTIN) are taken from it.
 */
export function onGstin(f, { pan = true } = {}) {
  return (e) => {
    const value = e.target.value.toUpperCase();
    const before = fromGstin(f.values.gstin);
    f.setValue('gstin', value);
    const info = fromGstin(value);
    if (!info) return;
    if ('stateCode' in f.values) f.setValue('stateCode', info.stateCode);
    if (pan && 'pan' in f.values && (!f.values.pan || (before && compactId(f.values.pan) === before.pan))) f.setValue('pan', info.pan);
  };
}
