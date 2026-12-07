// Four agrarian slide styles; the slide components read the active one through the shared `C` object.
export const THEMES = {
  harvest: {
    id: 'harvest', label: 'Harvest', swatch: ['#14281f', '#d97706', '#f4f1e8'],
    navy: '#14281f', teal: '#2f7d4f', blue: '#d97706', amber: '#b45309', slate: '#5f6f62', border: '#dcd7c6', bg: '#f4f1e8',
    card: '#ffffff', soft: '#eef0e3', tint: '#fbf1d9', tintBorder: '#ecd59a', tintInk: '#7a4a06', accent: '#d97706',
    tableHead: '#14281f', tableTotal: '#eaeedd', productColors: ['#d97706', '#2f7d4f', '#8a5a1e', '#4f7a3a', '#b45309', '#6b8e23'],
    display: "'Trebuchet MS', 'Segoe UI', Arial, sans-serif", body: "'Segoe UI', Arial, sans-serif", titleCase: 'none',
    header: 'plain', panel: 'label', titleVariant: 'dark',
  },
  wheat: {
    id: 'wheat', label: 'Golden Wheat', swatch: ['#4a3418', '#c68a1a', '#faf3de'],
    navy: '#4a3418', teal: '#b8860b', blue: '#8a5a1e', amber: '#b45309', slate: '#7a6a4f', border: '#e2d3a8', bg: '#faf3de',
    card: '#fffdf5', soft: '#f6ecc9', tint: '#f3e3b0', tintBorder: '#d9bd6a', tintInk: '#5b3a0c', accent: '#c68a1a',
    tableHead: '#4a3418', tableTotal: '#f1e4b8', productColors: ['#c68a1a', '#8a5a1e', '#a1703a', '#6b8e23', '#b45309', '#7a6a4f'],
    display: "Georgia, 'Palatino Linotype', serif", body: "'Trebuchet MS', 'Segoe UI', Arial, sans-serif", titleCase: 'none',
    header: 'bar', panel: 'bar', titleVariant: 'parchment',
  },
  soybean: {
    id: 'soybean', label: 'Soybean Rows', swatch: ['#2f4a1f', '#8fbc2a', '#eef3e3'],
    navy: '#2f4a1f', teal: '#6b8e23', blue: '#4d7c0f', amber: '#a16207', slate: '#5b6b4a', border: '#cfdcb8', bg: '#eef3e3',
    card: '#fbfdf6', soft: '#e4edd2', tint: '#dfeccb', tintBorder: '#a9c77a', tintInk: '#2f4a1f', accent: '#8fbc2a',
    tableHead: '#2f4a1f', tableTotal: '#dbe7c3', productColors: ['#4d7c0f', '#6b8e23', '#a16207', '#2f4a1f', '#84a82f', '#7c6f3a'],
    display: "'Segoe UI', Verdana, Arial, sans-serif", body: "'Segoe UI', Verdana, Arial, sans-serif", titleCase: 'uppercase',
    header: 'stripe', panel: 'bar', titleVariant: 'rows',
  },
  barn: {
    id: 'barn', label: 'Barn & Sky', swatch: ['#8f2a1d', '#2f6f93', '#fbf7ef'],
    navy: '#8f2a1d', teal: '#2f6f93', blue: '#2f6f93', amber: '#b45309', slate: '#6b6358', border: '#e4dccd', bg: '#fbf7ef',
    card: '#ffffff', soft: '#f3ece0', tint: '#dcecf5', tintBorder: '#9cc4da', tintInk: '#1f4f6b', accent: '#c2412d',
    tableHead: '#8f2a1d', tableTotal: '#efe5d4', productColors: ['#8f2a1d', '#2f6f93', '#b45309', '#4d6b3a', '#6b6358', '#c2412d'],
    display: "Georgia, 'Times New Roman', serif", body: "'Segoe UI', Arial, sans-serif", titleCase: 'none',
    header: 'bar', panel: 'label', titleVariant: 'sky',
  },
};

export const THEME_LIST = Object.values(THEMES);

// Mutable on purpose: slides call applyTheme() before rendering so inline styles can read C.* directly.
export const C = { ...THEMES.harvest };
export const applyTheme = (id) => Object.assign(C, THEMES[id] || THEMES.harvest);
