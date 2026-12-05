// Small hand-made dataset shaped like the tarkov.dev response, for offline tests.
const v = (name, normalizedName, priceRUB) => ({ priceRUB, vendor: { name, normalizedName } });
const icon = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2264%22 height=%2264%22%3E%3Crect width=%2264%22 height=%2264%22 fill=%22%23444%22/%3E%3C/svg%3E';

export const data = {
  items: [
    { id: 'ledx', name: 'LEDX Skin Transilluminator', shortName: 'LEDX', width: 1, height: 1, basePrice: 200000, avg24hPrice: 900000, lastLowPrice: 880000, changeLast48hPercent: 3.2, types: ['meds', 'barter'], iconLink: icon, minLevelForFlea: 0, category: { name: 'Medical supplies' }, sellFor: [v('Therapist', 'therapist', 140000), v('Flea Market', 'flea-market', 880000)] },
    { id: 'gpu', name: 'Graphics card', shortName: 'GPU', width: 2, height: 1, basePrice: 105000, avg24hPrice: 520000, lastLowPrice: 510000, types: ['barter'], iconLink: icon, minLevelForFlea: 0, category: { name: 'Electronics' }, sellFor: [v('Therapist', 'therapist', 74000), v('Flea Market', 'flea-market', 510000)] },
    { id: 'bolts', name: 'Bolts', shortName: 'Bolts', width: 1, height: 1, basePrice: 9500, avg24hPrice: 14000, lastLowPrice: 13500, types: ['barter'], iconLink: icon, minLevelForFlea: 0, category: { name: 'Building material' }, sellFor: [v('Mechanic', 'mechanic', 6650), v('Flea Market', 'flea-market', 13500)] },
    { id: 'tush', name: 'Can of beef stew (Large)', shortName: 'Tushonka', width: 1, height: 1, basePrice: 15500, avg24hPrice: 14000, lastLowPrice: 13000, types: ['provisions'], iconLink: icon, minLevelForFlea: 0, category: { name: 'Food' }, sellFor: [v('Jaeger', 'jaeger', 11000), v('Flea Market', 'flea-market', 13000)] },
    { id: 'salewa', name: 'Salewa first aid kit', shortName: 'Salewa', width: 1, height: 2, basePrice: 21000, avg24hPrice: 25000, lastLowPrice: 24000, types: ['meds'], iconLink: icon, minLevelForFlea: 0, category: { name: 'Medikit' }, sellFor: [v('Therapist', 'therapist', 14700), v('Flea Market', 'flea-market', 24000)] },
    { id: 'tri', name: 'Tri-Zip assault backpack', shortName: 'Tri-Zip', width: 5, height: 5, basePrice: 52000, avg24hPrice: 60000, lastLowPrice: 58000, types: ['backpack', 'wearable'], iconLink: icon, minLevelForFlea: 0, category: { name: 'Backpack' }, sellFor: [v('Ragman', 'ragman', 36400), v('Flea Market', 'flea-market', 58000)] },
    { id: 'm4', name: 'Colt M4A1 5.56x45 assault rifle', shortName: 'M4A1', width: 4, height: 2, basePrice: 30000, avg24hPrice: null, lastLowPrice: null, types: ['gun', 'noFlea'], iconLink: icon, minLevelForFlea: 0, category: { name: 'Assault rifle' }, sellFor: [v('Mechanic', 'mechanic', 21000)] },
    { id: 'm4preset', name: 'Colt M4A1 5.56x45 assault rifle Default', shortName: 'M4A1', width: 4, height: 2, basePrice: 60000, avg24hPrice: null, lastLowPrice: null, types: ['gun', 'preset'], iconLink: icon, category: { name: 'Assault rifle' }, sellFor: [v('Mechanic', 'mechanic', 42000)] },
    { id: 'rub', name: 'Roubles', shortName: 'RUB', width: 1, height: 1, basePrice: 1, types: ['barter'], iconLink: icon, category: { name: 'Money' }, sellFor: [] },
  ],
  tasks: [
    { id: 't1', name: 'Shortage', minPlayerLevel: 1, kappaRequired: true, factionName: 'Any', trader: { name: 'Therapist' },
      objectives: [{ id: 'o1', type: 'findItem', optional: false, count: 3, foundInRaid: true, items: [{ id: 'salewa' }] },
                   { id: 'o2', type: 'giveItem', optional: false, count: 3, foundInRaid: true, items: [{ id: 'salewa' }] }] },
    { id: 't2', name: 'Farming Part 4', minPlayerLevel: 20, kappaRequired: false, factionName: 'Any', trader: { name: 'Mechanic' },
      objectives: [{ id: 'o3', type: 'giveItem', optional: false, count: 2, foundInRaid: false, items: [{ id: 'gpu' }] }] },
    { id: 't3', name: 'USEC only task', minPlayerLevel: 5, kappaRequired: false, factionName: 'USEC', trader: { name: 'Peacekeeper' },
      objectives: [{ id: 'o4', type: 'giveItem', optional: false, count: 5, foundInRaid: false, items: [{ id: 'bolts' }] }] },
  ],
  hideoutStations: [
    { id: 'h1', name: 'Lavatory', normalizedName: 'lavatory', levels: [
      { level: 1, itemRequirements: [{ count: 1, item: { id: 'bolts', category: { name: 'Building material' } }, attributes: [] }] },
      { level: 2, itemRequirements: [{ count: 2, item: { id: 'bolts', category: { name: 'Building material' } }, attributes: [] },
                                     { count: 100000, item: { id: 'rub', category: { name: 'Money' } }, attributes: [] }] },
    ] },
  ],
  fleaMarket: { enabled: true, minPlayerLevel: 15, sellOfferFeeRate: 0.03, sellRequirementFeeRate: 0.03 },
};
