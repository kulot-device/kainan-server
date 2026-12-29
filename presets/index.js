/*
|--------------------------------------------------------------------------
| BUSINESS TYPE PRESETS
|--------------------------------------------------------------------------
| Ginagamit ito sa initial setup (setup wizard). Bawat preset ay may:
|  - default na settings (bayad muna?, may mesa?, order types...)
|  - theme color
|  - sample na categories, menu items at add-ons
|
| Lahat ng ito ay pwedeng baguhin pagkatapos ng setup.
| `kainan` ang default.
|
| Ang `addOns` sa isang menu item ay listahan ng add-on names na
| pwedeng idagdag. Kapag wala, lahat ng add-ons ay pwede.
*/

const ALL_TYPES = ['Dine-In', 'Take-Out', 'Delivery']

const DRINKS = {
  name: 'Inumin',
  icon: '🥤',
  items: [
    { name: 'Softdrinks (Mismo)', price: 25, addOns: [] },
    { name: 'Iced Tea', price: 30, addOns: [] },
    { name: 'Bottled Water', price: 20, addOns: [] }
  ]
}

const RICE = {
  name: 'Kanin',
  icon: '🍚',
  items: [
    { name: 'Plain Rice', price: 15 },
    { name: 'Garlic Rice', price: 25 }
  ]
}

export const PRESETS = {
  kainan: {
    label: 'Kainan',
    emoji: '🍽️',
    description: 'Pangkalahatang kainan — ulam, silog, merienda. Pinaka-flexible na setup.',
    themeColor: '#b45309',
    settings: {
      payFirst: false,
      useTables: true,
      kitchenEnabled: true,
      orderTypes: ALL_TYPES,
      defaultOrderType: 'Dine-In'
    },
    tableCount: 10,
    addOns: [
      { name: 'Extra Rice', price: 15 },
      { name: 'Itlog', price: 15 },
      { name: 'Extra Sabaw', price: 0 }
    ],
    categories: [
      {
        name: 'Ulam',
        icon: '🍲',
        items: [
          { name: 'Adobong Manok', price: 85 },
          { name: 'Sinigang na Baboy', price: 95 },
          { name: 'Menudo', price: 85 },
          { name: 'Bicol Express', price: 90 },
          { name: 'Pinakbet', price: 70 },
          { name: 'Ginataang Gulay', price: 65 }
        ]
      },
      {
        name: 'Silog',
        icon: '🍳',
        items: [
          { name: 'Tapsilog', price: 110 },
          { name: 'Longsilog', price: 95 },
          { name: 'Tocilog', price: 95 }
        ]
      },
      {
        name: 'Merienda',
        icon: '🥟',
        items: [
          { name: 'Pancit Canton', price: 60 },
          { name: 'Lumpiang Shanghai (5 pcs)', price: 50 },
          { name: 'Turon', price: 20 }
        ]
      },
      RICE,
      DRINKS
    ]
  },

  karinderia: {
    label: 'Karinderia',
    emoji: '🍛',
    description: 'Turo-turo na ulam at kanin. Bayad muna bago kumain.',
    themeColor: '#15803d',
    settings: {
      payFirst: true,
      useTables: false,
      kitchenEnabled: false,
      orderTypes: ['Dine-In', 'Take-Out'],
      defaultOrderType: 'Dine-In'
    },
    tableCount: 0,
    addOns: [
      { name: 'Extra Rice', price: 15 },
      { name: 'Half Rice', price: 10 },
      { name: 'Extra Sabaw', price: 0 },
      { name: 'Itlog', price: 15 }
    ],
    categories: [
      {
        name: 'Ulam',
        icon: '🍲',
        items: [
          { name: 'Adobo', price: 70 },
          { name: 'Afritada', price: 75 },
          { name: 'Sinigang', price: 80 },
          { name: 'Ginisang Monggo', price: 50 },
          { name: 'Pinakbet', price: 55 },
          { name: 'Tortang Talong', price: 45 },
          { name: 'Pritong Isda', price: 65 },
          { name: 'Dinuguan', price: 70 },
          { name: 'Laing', price: 55 },
          { name: 'Chopsuey', price: 55 }
        ]
      },
      {
        name: 'Combo',
        icon: '🍱',
        items: [
          { name: '1 Ulam + Rice', price: 75 },
          { name: '2 Ulam + Rice', price: 120 }
        ]
      },
      { name: 'Kanin', icon: '🍚', items: [{ name: 'Rice', price: 15 }] },
      {
        name: 'Inumin',
        icon: '🥤',
        items: [
          { name: 'Softdrinks', price: 25, addOns: [] },
          { name: "Sago't Gulaman", price: 20, addOns: [] },
          { name: 'Bottled Water', price: 15, addOns: [] }
        ]
      }
    ]
  },

  lomihan: {
    label: 'Lomihan',
    emoji: '🍜',
    description: 'Lomi, pancit at mga sides. May mesa, bayad pagkatapos kumain.',
    themeColor: '#7f1d1d',
    settings: {
      payFirst: false,
      useTables: true,
      kitchenEnabled: true,
      orderTypes: ALL_TYPES,
      defaultOrderType: 'Dine-In'
    },
    tableCount: 12,
    addOns: [
      { name: 'Extra Kikiam', price: 15 },
      { name: 'Extra Itlog', price: 15 },
      { name: 'Extra Chicharon', price: 15 },
      { name: 'Extra Atay', price: 20 },
      { name: 'Extra Noodles', price: 20 }
    ],
    categories: [
      {
        name: 'Lomi',
        icon: '🍜',
        items: [
          { name: 'Regular Lomi', price: 75 },
          { name: 'Special Lomi', price: 95 },
          { name: 'Lomi Overload', price: 130 },
          { name: 'Jumbo Lomi (Pang-Barkada)', price: 280 }
        ]
      },
      {
        name: 'Pancit',
        icon: '🥢',
        items: [
          { name: 'Pancit Canton', price: 85 },
          { name: 'Pancit Bihon', price: 80 },
          { name: 'Pancit Guisado', price: 90 }
        ]
      },
      {
        name: 'Sides',
        icon: '🥟',
        items: [
          { name: 'Siomai (4 pcs)', price: 40 },
          { name: 'Lumpiang Shanghai (5 pcs)', price: 50 },
          { name: 'Puto', price: 10 }
        ]
      },
      { name: 'Kanin', icon: '🍚', items: [{ name: 'Plain Rice', price: 15 }] },
      DRINKS
    ]
  },

  lugawan: {
    label: 'Lugawan',
    emoji: '🥣',
    description: 'Lugaw, goto, arroz caldo at tokwa’t baboy. Mabilisang bayad muna.',
    themeColor: '#a16207',
    settings: {
      payFirst: true,
      useTables: false,
      kitchenEnabled: false,
      orderTypes: ['Dine-In', 'Take-Out'],
      defaultOrderType: 'Dine-In'
    },
    tableCount: 0,
    addOns: [
      { name: 'Itlog', price: 15 },
      { name: 'Tokwa', price: 15 },
      { name: 'Chicharon', price: 15 },
      { name: 'Extra Tuwalya', price: 25 },
      { name: 'Toasted Garlic', price: 5 }
    ],
    categories: [
      {
        name: 'Lugaw',
        icon: '🥣',
        items: [
          { name: 'Plain Lugaw', price: 25 },
          { name: 'Lugaw with Itlog', price: 40 },
          { name: 'Goto', price: 55 },
          { name: 'Arroz Caldo', price: 60 },
          { name: 'Special Goto Overload', price: 85 }
        ]
      },
      {
        name: 'Sides',
        icon: '🍢',
        items: [
          { name: "Tokwa't Baboy", price: 60 },
          { name: 'Lumpiang Gulay', price: 25 },
          { name: 'Pritong Tokwa', price: 20 },
          { name: 'Puto', price: 10 }
        ]
      },
      {
        name: 'Inumin',
        icon: '☕',
        items: [
          { name: 'Kape', price: 20, addOns: [] },
          { name: "Sago't Gulaman", price: 20, addOns: [] },
          { name: 'Softdrinks', price: 25, addOns: [] }
        ]
      }
    ]
  },

  tapsilogan: {
    label: 'Tapsilogan',
    emoji: '🍳',
    description: 'Lahat ng -silog! Kanin, itlog at ulam — pang-almusal hanggang madaling-araw.',
    themeColor: '#c2410c',
    settings: {
      payFirst: false,
      useTables: true,
      kitchenEnabled: true,
      orderTypes: ALL_TYPES,
      defaultOrderType: 'Dine-In'
    },
    tableCount: 8,
    addOns: [
      { name: 'Extra Itlog', price: 15 },
      { name: 'Extra Garlic Rice', price: 25 },
      { name: 'Atchara', price: 10 },
      { name: 'Cheese', price: 15 }
    ],
    categories: [
      {
        name: 'Silog',
        icon: '🍳',
        items: [
          { name: 'Tapsilog', price: 120 },
          { name: 'Tocilog', price: 100 },
          { name: 'Longsilog', price: 100 },
          { name: 'Hotsilog', price: 85 },
          { name: 'Bangsilog', price: 120 },
          { name: 'Chicksilog', price: 110 },
          { name: 'Porksilog', price: 110 },
          { name: 'Cornsilog', price: 85 },
          { name: 'Spamsilog', price: 120 }
        ]
      },
      {
        name: 'Ala Carte',
        icon: '🥩',
        items: [
          { name: 'Tapa', price: 90 },
          { name: 'Tocino', price: 75 },
          { name: 'Longganisa', price: 75 }
        ]
      },
      RICE,
      {
        name: 'Inumin',
        icon: '☕',
        items: [
          { name: 'Kape', price: 25, addOns: [] },
          { name: 'Iced Tea', price: 30, addOns: [] },
          { name: 'Softdrinks', price: 25, addOns: [] }
        ]
      }
    ]
  },

  paresan: {
    label: 'Paresan',
    emoji: '🥘',
    description: 'Beef pares, mami at siomai rice. Mainit na sabaw, mabilis na serve.',
    themeColor: '#78350f',
    settings: {
      payFirst: false,
      useTables: true,
      kitchenEnabled: true,
      orderTypes: ALL_TYPES,
      defaultOrderType: 'Dine-In'
    },
    tableCount: 10,
    addOns: [
      { name: 'Extra Itlog', price: 15 },
      { name: 'Extra Garlic Rice', price: 25 },
      { name: 'Extra Laman', price: 40 },
      { name: 'Extra Sabaw', price: 0 },
      { name: 'Chili Garlic', price: 0 }
    ],
    categories: [
      {
        name: 'Pares',
        icon: '🥘',
        items: [
          { name: 'Beef Pares', price: 95 },
          { name: 'Pares Special (may Itlog)', price: 115 },
          { name: 'Pares Mami', price: 110 },
          { name: 'Pares Overload', price: 150 }
        ]
      },
      {
        name: 'Mami',
        icon: '🍜',
        items: [
          { name: 'Beef Mami', price: 90 },
          { name: 'Chicken Mami', price: 80 },
          { name: 'Wonton Mami', price: 85 }
        ]
      },
      {
        name: 'Rice Meals',
        icon: '🍱',
        items: [
          { name: 'Siomai Rice', price: 70 },
          { name: 'Lumpia Rice', price: 70 }
        ]
      },
      RICE,
      DRINKS
    ]
  },

  burgeran: {
    label: 'Burgeran',
    emoji: '🍔',
    description: 'Burgers, fries at combo meals. Order at bayad sa counter, mabilisang take-out.',
    themeColor: '#dc2626',
    settings: {
      payFirst: true,
      useTables: false,
      kitchenEnabled: true,
      orderTypes: ['Take-Out', 'Dine-In', 'Delivery'],
      defaultOrderType: 'Take-Out'
    },
    tableCount: 0,
    addOns: [
      { name: 'Extra Cheese', price: 15 },
      { name: 'Extra Patty', price: 35 },
      { name: 'Bacon', price: 25 },
      { name: 'Itlog', price: 15 },
      { name: 'Jalapeño', price: 10 }
    ],
    categories: [
      {
        name: 'Burgers',
        icon: '🍔',
        items: [
          { name: 'Classic Burger', price: 59 },
          { name: 'Cheeseburger', price: 69 },
          { name: 'Double Cheeseburger', price: 99 },
          { name: 'Bacon Cheeseburger', price: 109 },
          { name: 'Chicken Burger', price: 79 }
        ]
      },
      {
        name: 'Fries & Sides',
        icon: '🍟',
        items: [
          { name: 'Fries (Regular)', price: 45, addOns: [] },
          { name: 'Fries (Large)', price: 65, addOns: [] },
          { name: 'Cheesy Fries', price: 75, addOns: [] },
          { name: 'Onion Rings', price: 60, addOns: [] }
        ]
      },
      {
        name: 'Sandwiches',
        icon: '🌭',
        items: [
          { name: 'Hotdog Sandwich', price: 49 },
          { name: 'Ham & Cheese', price: 55 }
        ]
      },
      {
        name: 'Combo Meals',
        icon: '🍱',
        items: [
          { name: 'Burger + Fries + Drink', price: 129 },
          { name: 'Cheeseburger + Fries + Drink', price: 139 }
        ]
      },
      {
        name: 'Drinks',
        icon: '🥤',
        items: [
          { name: 'Softdrinks', price: 25, addOns: [] },
          { name: 'Iced Tea', price: 30, addOns: [] },
          { name: 'Milkshake', price: 75, addOns: [] }
        ]
      }
    ]
  }
}

export const DEFAULT_BUSINESS_TYPE = 'kainan'

// Ayos ng pagpapakita sa setup wizard (kainan muna dahil default)
export const BUSINESS_TYPES = [
  'kainan',
  'karinderia',
  'lomihan',
  'lugawan',
  'tapsilogan',
  'paresan',
  'burgeran'
]

export function getPreset (type) {
  return PRESETS[type] || PRESETS[DEFAULT_BUSINESS_TYPE]
}

// Buod para sa setup wizard (walang buong menu)
export function presetSummaries () {
  return BUSINESS_TYPES.map(key => {
    const p = PRESETS[key]
    return {
      key,
      label: p.label,
      emoji: p.emoji,
      description: p.description,
      themeColor: p.themeColor,
      settings: p.settings,
      tableCount: p.tableCount,
      isDefault: key === DEFAULT_BUSINESS_TYPE,
      categories: p.categories.map(c => ({
        name: c.name,
        icon: c.icon,
        sample: c.items.slice(0, 3).map(i => i.name),
        count: c.items.length
      })),
      addOns: p.addOns.map(a => a.name)
    }
  })
}

/*
|--------------------------------------------------------------------------
| SAMPLE INVENTORY AT RECIPES
|--------------------------------------------------------------------------
| items: master list ng sangkap/packaging
| recipes: { 'Pangalan ng Menu Item': { 'Sangkap': dami kada order } }
| addOnRecipes: pareho, para sa add-ons
| trackStockCategories: mga category na bibilangin ang servings
|   (hal. luto nang ulam sa karinderia). Walang limit hangga't hindi
|   nilalagyan ng bilang ng Manager/Owner.
|
| Mga sample lang ang dami at presyo — i-adjust ayon sa aktwal.
*/

const RICE_RECIPES = {
  'Plain Rice': { Bigas: 0.08 },
  'Garlic Rice': { Bigas: 0.08, Bawang: 0.005 },
  Rice: { Bigas: 0.08 }
}
const DRINK_RECIPES = {
  'Softdrinks (Mismo)': { 'Softdrinks (Mismo)': 1 },
  Softdrinks: { Softdrinks: 1 },
  'Bottled Water': { 'Bottled Water': 1 }
}
const SILOG = (meat, qty) => ({ [meat]: qty, Itlog: 1, Bigas: 0.08, Bawang: 0.005 })

const inv = (name, unit, unitCost, minimumStock, category = 'Sangkap') => ({ name, unit, unitCost, minimumStock, category })
const BIGAS = inv('Bigas', 'kg', 52, 10)
const ITLOG = inv('Itlog', 'pcs', 9, 30)
const BAWANG = inv('Bawang', 'kg', 140, 0.5)
const SOFTDRINKS_MISMO = inv('Softdrinks (Mismo)', 'pcs', 18, 24)
const SOFTDRINKS = inv('Softdrinks', 'pcs', 18, 24)
const WATER = inv('Bottled Water', 'pcs', 10, 24)
const CONTAINER = inv('Take-out Container', 'pcs', 6, 50, 'Packaging')

export const PRESET_INVENTORY = {
  kainan: {
    items: [BIGAS, ITLOG, BAWANG, inv('Manok', 'kg', 220, 3), inv('Baboy', 'kg', 320, 3), inv('Tapa', 'kg', 450, 1),
      inv('Longganisa', 'pcs', 12, 20), inv('Tocino', 'kg', 260, 1), SOFTDRINKS_MISMO, WATER, CONTAINER],
    recipes: {
      ...RICE_RECIPES,
      ...DRINK_RECIPES,
      'Adobong Manok': { Manok: 0.2 },
      'Sinigang na Baboy': { Baboy: 0.2 },
      Menudo: { Baboy: 0.15 },
      'Bicol Express': { Baboy: 0.15 },
      Tapsilog: SILOG('Tapa', 0.1),
      Longsilog: SILOG('Longganisa', 2),
      Tocilog: SILOG('Tocino', 0.1)
    },
    addOnRecipes: { 'Extra Rice': { Bigas: 0.08 }, Itlog: { Itlog: 1 } },
    trackStockCategories: ['Ulam']
  },

  karinderia: {
    items: [BIGAS, ITLOG, SOFTDRINKS, WATER, CONTAINER],
    recipes: {
      ...RICE_RECIPES,
      ...DRINK_RECIPES,
      '1 Ulam + Rice': { Bigas: 0.08 },
      '2 Ulam + Rice': { Bigas: 0.08 },
      'Tortang Talong': { Itlog: 1 }
    },
    addOnRecipes: { 'Extra Rice': { Bigas: 0.08 }, 'Half Rice': { Bigas: 0.04 }, Itlog: { Itlog: 1 } },
    trackStockCategories: ['Ulam']
  },

  lomihan: {
    items: [inv('Lomi Noodles', 'kg', 90, 5), ITLOG, inv('Kikiam', 'pcs', 2.5, 50), inv('Chicharon', 'pack', 25, 5),
      inv('Atay ng Baboy', 'kg', 200, 1), inv('Pancit Canton Noodles', 'kg', 120, 2), inv('Bihon', 'kg', 110, 2),
      inv('Siomai', 'pcs', 5, 40), BIGAS, SOFTDRINKS_MISMO, WATER, CONTAINER],
    recipes: {
      ...RICE_RECIPES,
      ...DRINK_RECIPES,
      'Regular Lomi': { 'Lomi Noodles': 0.15, Kikiam: 2 },
      'Special Lomi': { 'Lomi Noodles': 0.15, Itlog: 1, Kikiam: 3, 'Atay ng Baboy': 0.03 },
      'Lomi Overload': { 'Lomi Noodles': 0.2, Itlog: 2, Kikiam: 4, 'Atay ng Baboy': 0.05, Chicharon: 0.5 },
      'Jumbo Lomi (Pang-Barkada)': { 'Lomi Noodles': 0.6, Itlog: 4, Kikiam: 10, 'Atay ng Baboy': 0.1, Chicharon: 1 },
      'Pancit Canton': { 'Pancit Canton Noodles': 0.12 },
      'Pancit Bihon': { Bihon: 0.12 },
      'Pancit Guisado': { 'Pancit Canton Noodles': 0.06, Bihon: 0.06 },
      'Siomai (4 pcs)': { Siomai: 4 }
    },
    addOnRecipes: {
      'Extra Kikiam': { Kikiam: 2 },
      'Extra Itlog': { Itlog: 1 },
      'Extra Chicharon': { Chicharon: 0.25 },
      'Extra Atay': { 'Atay ng Baboy': 0.03 },
      'Extra Noodles': { 'Lomi Noodles': 0.08 }
    },
    trackStockCategories: []
  },

  lugawan: {
    items: [BIGAS, ITLOG, inv('Tokwa', 'pcs', 6, 20), inv('Tuwalya (Goto)', 'kg', 280, 1), inv('Manok', 'kg', 220, 1),
      inv('Chicharon', 'pack', 25, 5), SOFTDRINKS, CONTAINER],
    recipes: {
      ...DRINK_RECIPES,
      'Plain Lugaw': { Bigas: 0.05 },
      'Lugaw with Itlog': { Bigas: 0.05, Itlog: 1 },
      Goto: { Bigas: 0.05, 'Tuwalya (Goto)': 0.05 },
      'Arroz Caldo': { Bigas: 0.05, Manok: 0.06 },
      'Special Goto Overload': { Bigas: 0.06, 'Tuwalya (Goto)': 0.08, Itlog: 1, Chicharon: 0.25 },
      "Tokwa't Baboy": { Tokwa: 2 },
      'Pritong Tokwa': { Tokwa: 1 }
    },
    addOnRecipes: {
      Itlog: { Itlog: 1 },
      Tokwa: { Tokwa: 1 },
      Chicharon: { Chicharon: 0.25 },
      'Extra Tuwalya': { 'Tuwalya (Goto)': 0.05 }
    },
    trackStockCategories: []
  },

  tapsilogan: {
    items: [inv('Tapa', 'kg', 450, 2), inv('Tocino', 'kg', 260, 2), inv('Longganisa', 'pcs', 12, 30), inv('Hotdog', 'pcs', 8, 20),
      inv('Bangus', 'pcs', 90, 5), inv('Manok', 'kg', 220, 2), inv('Liempo', 'kg', 340, 2), inv('Corned Beef', 'can', 45, 6),
      inv('Spam', 'can', 190, 3), ITLOG, BIGAS, BAWANG, SOFTDRINKS, CONTAINER],
    recipes: {
      ...RICE_RECIPES,
      ...DRINK_RECIPES,
      Tapsilog: SILOG('Tapa', 0.1),
      Tocilog: SILOG('Tocino', 0.1),
      Longsilog: SILOG('Longganisa', 2),
      Hotsilog: SILOG('Hotdog', 2),
      Bangsilog: SILOG('Bangus', 0.5),
      Chicksilog: SILOG('Manok', 0.15),
      Porksilog: SILOG('Liempo', 0.12),
      Cornsilog: SILOG('Corned Beef', 0.33),
      Spamsilog: SILOG('Spam', 0.25),
      Tapa: { Tapa: 0.1 },
      Tocino: { Tocino: 0.1 },
      Longganisa: { Longganisa: 2 }
    },
    addOnRecipes: { 'Extra Itlog': { Itlog: 1 }, 'Extra Garlic Rice': { Bigas: 0.08, Bawang: 0.005 } },
    trackStockCategories: []
  },

  paresan: {
    items: [inv('Baka (Pares)', 'kg', 380, 3), inv('Mami Noodles', 'kg', 80, 3), inv('Wonton', 'pcs', 4, 30),
      inv('Siomai', 'pcs', 5, 40), inv('Lumpiang Shanghai', 'pcs', 4, 30), ITLOG, BIGAS, BAWANG, SOFTDRINKS_MISMO, WATER, CONTAINER],
    recipes: {
      ...RICE_RECIPES,
      ...DRINK_RECIPES,
      'Beef Pares': { 'Baka (Pares)': 0.12, Bigas: 0.08, Bawang: 0.005 },
      'Pares Special (may Itlog)': { 'Baka (Pares)': 0.12, Itlog: 1, Bigas: 0.08, Bawang: 0.005 },
      'Pares Mami': { 'Baka (Pares)': 0.1, 'Mami Noodles': 0.12 },
      'Pares Overload': { 'Baka (Pares)': 0.2, Itlog: 1, Bigas: 0.08, Bawang: 0.005 },
      'Beef Mami': { 'Baka (Pares)': 0.08, 'Mami Noodles': 0.12 },
      'Chicken Mami': { 'Mami Noodles': 0.12 },
      'Wonton Mami': { 'Mami Noodles': 0.12, Wonton: 5 },
      'Siomai Rice': { Siomai: 4, Bigas: 0.08 },
      'Lumpia Rice': { 'Lumpiang Shanghai': 4, Bigas: 0.08 }
    },
    addOnRecipes: {
      'Extra Itlog': { Itlog: 1 },
      'Extra Garlic Rice': { Bigas: 0.08, Bawang: 0.005 },
      'Extra Laman': { 'Baka (Pares)': 0.06 }
    },
    trackStockCategories: []
  },

  burgeran: {
    items: [inv('Burger Bun', 'pcs', 8, 30), inv('Beef Patty', 'pcs', 18, 30), inv('Chicken Patty', 'pcs', 22, 15),
      inv('Cheese Slice', 'pcs', 6, 30), inv('Bacon', 'pcs', 12, 20), inv('Fries (Frozen)', 'kg', 160, 3),
      inv('Hotdog', 'pcs', 8, 15), inv('Hotdog Bun', 'pcs', 6, 15), inv('Ham', 'pcs', 7, 15), inv('Onion Rings (Frozen)', 'kg', 220, 1),
      ITLOG, SOFTDRINKS, inv('Burger Wrapper', 'pcs', 1.5, 100, 'Packaging'), inv('Paper Bag', 'pcs', 2, 100, 'Packaging')],
    recipes: {
      ...DRINK_RECIPES,
      'Classic Burger': { 'Burger Bun': 1, 'Beef Patty': 1, 'Burger Wrapper': 1 },
      Cheeseburger: { 'Burger Bun': 1, 'Beef Patty': 1, 'Cheese Slice': 1, 'Burger Wrapper': 1 },
      'Double Cheeseburger': { 'Burger Bun': 1, 'Beef Patty': 2, 'Cheese Slice': 2, 'Burger Wrapper': 1 },
      'Bacon Cheeseburger': { 'Burger Bun': 1, 'Beef Patty': 1, 'Cheese Slice': 1, Bacon: 2, 'Burger Wrapper': 1 },
      'Chicken Burger': { 'Burger Bun': 1, 'Chicken Patty': 1, 'Burger Wrapper': 1 },
      'Fries (Regular)': { 'Fries (Frozen)': 0.1 },
      'Fries (Large)': { 'Fries (Frozen)': 0.15 },
      'Cheesy Fries': { 'Fries (Frozen)': 0.15, 'Cheese Slice': 1 },
      'Onion Rings': { 'Onion Rings (Frozen)': 0.1 },
      'Hotdog Sandwich': { Hotdog: 1, 'Hotdog Bun': 1 },
      'Ham & Cheese': { 'Burger Bun': 1, Ham: 2, 'Cheese Slice': 1 },
      'Burger + Fries + Drink': { 'Burger Bun': 1, 'Beef Patty': 1, 'Burger Wrapper': 1, 'Fries (Frozen)': 0.1, Softdrinks: 1, 'Paper Bag': 1 },
      'Cheeseburger + Fries + Drink': { 'Burger Bun': 1, 'Beef Patty': 1, 'Cheese Slice': 1, 'Burger Wrapper': 1, 'Fries (Frozen)': 0.1, Softdrinks: 1, 'Paper Bag': 1 }
    },
    addOnRecipes: {
      'Extra Cheese': { 'Cheese Slice': 1 },
      'Extra Patty': { 'Beef Patty': 1 },
      Bacon: { Bacon: 2 },
      Itlog: { Itlog: 1 }
    },
    trackStockCategories: []
  }
}
