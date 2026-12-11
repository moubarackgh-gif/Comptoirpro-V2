export type BeverageImageKey = 'beer-amber' | 'beer-dark' | 'soda-orange' | 'water' | 'juice' | 'energy';

export interface BeverageCatalogItem {
  id: string;
  name: string;
  category: string;
  image_url: string;
}

const imageUrl = (key: BeverageImageKey) => `/catalog/drinks/catalog-sheet.webp#${key}`;

/** Références de départ, modifiables librement par chaque établissement après sélection. */
export const BEVERAGE_CATALOG: BeverageCatalogItem[] = [
  { id: 'beaufort-50', name: 'Beaufort Lager 50cl', category: 'Bières', image_url: imageUrl('beer-amber') },
  { id: 'beninoise-33', name: 'La Béninoise 33cl', category: 'Bières', image_url: imageUrl('beer-dark') },
  { id: 'beninoise-65', name: 'La Béninoise 65cl', category: 'Bières', image_url: imageUrl('beer-dark') },
  { id: 'beninoise-kankpe-65', name: 'La Béninoise Kankpé 65cl', category: 'Bières', image_url: imageUrl('beer-dark') },
  { id: 'flag-65', name: 'Flag 65cl', category: 'Bières', image_url: imageUrl('beer-amber') },
  { id: 'castel-65', name: 'Castel Beer 65cl', category: 'Bières', image_url: imageUrl('beer-amber') },
  { id: 'guinness-50', name: 'Guinness 50cl', category: 'Bières', image_url: imageUrl('beer-dark') },
  { id: 'malta-guinness-33', name: 'Malta Guinness 33cl', category: 'Boissons maltées', image_url: imageUrl('beer-dark') },
  { id: 'coca-cola-50', name: 'Coca-Cola 50cl', category: 'Sodas', image_url: imageUrl('soda-orange') },
  { id: 'fanta-orange-50', name: 'Fanta Orange 50cl', category: 'Sodas', image_url: imageUrl('soda-orange') },
  { id: 'sprite-50', name: 'Sprite 50cl', category: 'Sodas', image_url: imageUrl('soda-orange') },
  { id: 'world-cola-50', name: 'World Cola 50cl', category: 'Sodas', image_url: imageUrl('soda-orange') },
  { id: 'youki-cocktail-50', name: 'Youki Cocktail 50cl', category: 'Sodas', image_url: imageUrl('soda-orange') },
  { id: 'possotome-05', name: 'Possotomè 50cl', category: 'Eaux', image_url: imageUrl('water') },
  { id: 'possotome-15', name: 'Possotomè 1,5L', category: 'Eaux', image_url: imageUrl('water') },
  { id: 'eau-minerale-15', name: 'Eau minérale 1,5L', category: 'Eaux', image_url: imageUrl('water') },
  { id: 'bissap-frais', name: 'Bissap frais', category: 'Jus', image_url: imageUrl('juice') },
  { id: 'gingembre-frais', name: 'Jus de gingembre', category: 'Jus', image_url: imageUrl('juice') },
  { id: 'ananas-frais', name: "Jus d'ananas", category: 'Jus', image_url: imageUrl('juice') },
  { id: 'orange-frais', name: "Jus d'orange", category: 'Jus', image_url: imageUrl('juice') },
  { id: 'xxl-energy-33', name: 'XXL Energy 33cl', category: 'Énergie', image_url: imageUrl('energy') },
  { id: 'energy-drink-25', name: 'Boisson énergisante 25cl', category: 'Énergie', image_url: imageUrl('energy') },
  { id: 'vin-rouge', name: 'Vin rouge', category: 'Vins', image_url: imageUrl('juice') },
  { id: 'vin-rose', name: 'Vin rosé', category: 'Vins', image_url: imageUrl('juice') },
];

const IMAGE_POSITIONS: Record<BeverageImageKey, string> = {
  'beer-amber': '0% 0%',
  'beer-dark': '100% 0%',
  'soda-orange': '0% 50%',
  water: '100% 50%',
  juice: '0% 100%',
  energy: '100% 100%',
};

export function getBeverageImageStyle(imageUrlValue: string) {
  const key = imageUrlValue.split('#')[1] as BeverageImageKey | undefined;
  if (!key || !(key in IMAGE_POSITIONS)) return undefined;
  return {
    backgroundImage: `url("${imageUrlValue.split('#')[0]}")`,
    backgroundSize: '200% 300%',
    backgroundPosition: IMAGE_POSITIONS[key],
    backgroundRepeat: 'no-repeat',
  };
}

export function findBeverageCatalogItem(id: string) {
  return BEVERAGE_CATALOG.find((item) => item.id === id);
}
