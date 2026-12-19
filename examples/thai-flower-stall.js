/* Example config: a Thai market stall selling garlands, flowers and offerings, interface in Thai.
   To use it, copy this file over config.js (it replaces the English sample). */
var POS_CONFIG = {
  language: 'th',
  languageSwitch: true,
  title: 'ขายหน้าร้าน',
  storageKey: 'pos-pwa-sheets-v1',
  currency: { symbol: '฿', before: true },
  denominations: [1000, 500, 100, 50, 20, 10, 5, 2, 1],
  coinBelow: 20,
  quickCash: [20, 50, 100, 500, 1000],
  // [name, unit price, pack quantity, pack price, colour 0-3, count stock 0/1]; price 0 = set it in the app
  items: [
    ['พวงมาลัยแขวนเล็ก', 10, 0, 0, 0, 0],
    ['พวงมาลัยแขวนใหญ่', 15, 0, 0, 0, 0],
    ['พวงมาลัยเกี้ยวเล็ก', 7, 3, 20, 0, 0],
    ['พวงมาลัยเกี้ยวใหญ่', 0, 0, 0, 0, 0],
    ['ดาวเรืองกำ', 0, 0, 0, 1, 0],
    ['กล้วยไม้กำ', 20, 0, 0, 1, 0],
    ['ไม้กระถาง', 35, 0, 0, 3, 1],
    ['หมาก', 0, 0, 0, 3, 1],
    ['น้ำแดง', 12, 0, 0, 2, 1],
    ['น้ำเปล่า', 5, 0, 0, 2, 1],
    ['ขนมเปี๊ยะ', 0, 0, 0, 3, 1],
    ['บุหรี่', 0, 0, 0, 3, 1]
  ]
};
if (typeof module !== 'undefined') module.exports = POS_CONFIG;
