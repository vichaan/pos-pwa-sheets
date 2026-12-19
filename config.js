/* Shop settings. Change this file for your own shop; the rest of the app stays the same.
   Everything here can also be changed later inside the app (Owner page), except currency and notes. */
var POS_CONFIG = {
  // Interface language: a key from i18n.js ('en', 'th', …). Empty = follow the device language, English if not available.
  // Staff can switch it anytime on Owner › Settings.
  language: '',

  // Show the 🌐 language button in the header so anyone using the app can switch. false = hide it.
  languageSwitch: true,

  // Optional title shown in the header; leave empty to use the language's default ("Point of sale").
  title: '',

  // Data on the device is stored under this name. Give each shop its own if several share one device.
  storageKey: 'pos-pwa-sheets-v1',

  // Money display.
  currency: { symbol: '฿', before: true },

  // Notes and coins shown on the Close day screen, largest first. Values below `coinBelow` are labelled as coins.
  denominations: [1000, 500, 100, 50, 20, 10, 5, 2, 1],
  coinBelow: 20,

  // Quick "customer gave" buttons on the payment screen.
  quickCash: [20, 50, 100, 500, 1000],

  // Starting product list, used only the first time the app opens. After that, edit products in the app.
  // [name, unit price, pack quantity, pack price, colour 0-3, count stock 0/1]
  // Example: a small drinks and snacks stall. "Bread roll" shows a pack price (1 for 7, 3 for 20).
  items: [
    ['Iced coffee', 45, 0, 0, 0, 0],
    ['Hot coffee', 40, 0, 0, 0, 0],
    ['Iced tea', 35, 0, 0, 0, 0],
    ['Bottled water', 10, 0, 0, 2, 1],
    ['Soft drink', 20, 0, 0, 2, 1],
    ['Bread roll', 7, 3, 20, 1, 0],
    ['Sandwich', 35, 0, 0, 1, 0],
    ['Fruit cup', 25, 0, 0, 3, 0],
    ['Snack bag', 15, 0, 0, 3, 1],
    ['Shopping bag', 2, 0, 0, 3, 1]
  ]
};
if (typeof module !== 'undefined') module.exports = POS_CONFIG;
