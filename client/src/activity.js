// The owner's Activity list in plain words: "Ravi added stock Atta Chakki". No code word ever shows; an action this
// list doesn't know yet is still written as words.
export const FLAG_NAMES = {
  product_listing: 'Product listing', non_gst_billing: 'Bills to customers without GSTIN', allow_negative_stock: 'Allow negative stock',
  line_discounts: 'Line discounts', final_price_billing: 'Final price on New bill', staff_can_cancel: 'Staff can cancel and change bills', staff_see_costs: 'Staff see purchase costs', low_stock_alerts: 'Low-stock alerts',
};

const ACTION = {
  bill_cancelled: 'cancelled bill', product_added: 'added product', product_changed: 'changed product', stock_added: 'added stock',
  stock_correction: 'corrected stock of', stock_damaged: 'marked as damaged some', user_added: 'added person',
  user_changed: 'changed person', password_reset: 'reset the password of', shop_updated: 'changed shop details', shop_created: 'opened the shop',
  shop_database_changed: 'changed the database of', non_gst_mode_changed: 'switched to GST on bills without GSTIN for',
  bill_number_start: 'set the next bill number to', warehouses_on: 'switched on warehouses', warehouses_off: 'switched off warehouses', place_added: 'added a warehouse', place_changed: 'changed a warehouse',
  place_closed: 'closed a warehouse', stock_moved: 'moved stock between warehouses', sale_place_fixed: 'put right where a bill\'s goods came from',
  whatsapp_connected: 'connected WhatsApp number', whatsapp_updated: 'changed the WhatsApp keys for', whatsapp_disconnected: 'disconnected WhatsApp number',
};
const onOff = (v) => (v ? 'on' : 'off');

/** { who, what, target, note } for one activity entry. */
export function activityText(e) {
  const d = e.detail || {};
  let what = ACTION[e.action];
  let target = e.target || '';
  let note = d.reason ? String(d.reason) : '';
  if (e.action === 'flag_changed') {
    what = `switched ${onOff(d.on)}`;
    target = FLAG_NAMES[e.target] || String(e.target || '').replace(/_/g, ' ');
  } else if (e.action === 'whatsapp_options') {
    const parts = [];
    if (typeof d.enabled === 'boolean') parts.push(`sending bills on WhatsApp ${onOff(d.enabled)}`);
    if (typeof d.sendByDefault === 'boolean') parts.push(`"Send on WhatsApp" ticked on new bills ${onOff(d.sendByDefault)}`);
    what = `switched ${parts.join(' and ') || 'WhatsApp settings'} for`;
  } else if (!what) {
    what = String(e.action || 'did something').replace(/_/g, ' ');
  }
  return { who: e.userName || 'Someone', what, target, note };
}
