export interface BeverageCatalogItem {
  id: string;
  name: string;
  category: string;
  /** URL Wikimedia Commons optimisée (miniature) ; null si aucune photo exacte et réutilisable n'a été vérifiée. */
  image_url: string | null;
}

const commons = (file: string, width = 360) =>
  `https://commons.wikimedia.org/wiki/Special:FilePath/${file}?width=${width}`;

/**
 * Références de départ. Une photo n'est affectée qu'à la marque réellement représentée.
 * Les formats d'une même bouteille réutilisent la même URL ; aucune copie d'image en base.
 */
export const BEVERAGE_CATALOG: BeverageCatalogItem[] = [
  { id: 'beaufort-50', name: 'Beaufort Lager 50cl', category: 'Bières', image_url: commons('Beaufort_bierre.png') },
  { id: 'beninoise-33', name: 'La Béninoise 33cl', category: 'Bières', image_url: commons('Bière_La_Béninoise.jpg') },
  { id: 'beninoise-65', name: 'La Béninoise 65cl', category: 'Bières', image_url: commons('Bière_La_Béninoise.jpg') },
  { id: 'beninoise-kankpe-65', name: 'La Béninoise Kankpé 65cl', category: 'Bières', image_url: null },
  { id: 'flag-65', name: 'Flag 65cl', category: 'Bières', image_url: null },
  { id: 'castel-65', name: 'Castel Beer 65cl', category: 'Bières', image_url: null },
  { id: 'guinness-50', name: 'Guinness 50cl', category: 'Bières', image_url: commons('Bouteille_de_Boisson_Guinness.jpg') },
  { id: 'malta-guinness-33', name: 'Malta Guinness 33cl', category: 'Boissons maltées', image_url: null },
  { id: 'coca-cola-50', name: 'Coca-Cola 50cl', category: 'Sodas', image_url: null },
  { id: 'fanta-orange-50', name: 'Fanta Orange 50cl', category: 'Sodas', image_url: null },
  { id: 'sprite-50', name: 'Sprite 50cl', category: 'Sodas', image_url: null },
  { id: 'world-cola-50', name: 'World Cola 50cl', category: 'Sodas', image_url: null },
  { id: 'youki-cocktail-50', name: 'Youki Cocktail 50cl', category: 'Sodas', image_url: null },
  { id: 'possotome-05', name: 'Possotomè 50cl', category: 'Eaux', image_url: commons('Bénin-Eau_minérale_Possotomé.jpg') },
  { id: 'possotome-15', name: 'Possotomè 1,5L', category: 'Eaux', image_url: commons('Bénin-Eau_minérale_Possotomé.jpg') },
  { id: 'eau-minerale-15', name: 'Eau minérale 1,5L', category: 'Eaux', image_url: null },
  { id: 'bissap-frais', name: 'Bissap frais', category: 'Jus', image_url: null },
  { id: 'gingembre-frais', name: 'Jus de gingembre', category: 'Jus', image_url: null },
  { id: 'ananas-frais', name: "Jus d'ananas", category: 'Jus', image_url: null },
  { id: 'orange-frais', name: "Jus d'orange", category: 'Jus', image_url: null },
  { id: 'xxl-energy-33', name: 'XXL Energy 33cl', category: 'Énergie', image_url: null },
  { id: 'energy-drink-25', name: 'Boisson énergisante 25cl', category: 'Énergie', image_url: null },
  { id: 'vin-rouge', name: 'Vin rouge', category: 'Vins', image_url: null },
  { id: 'vin-rose', name: 'Vin rosé', category: 'Vins', image_url: null },
  { id: 'tchakpalo', name: 'Tchakpalo', category: 'Boissons traditionnelles', image_url: commons('Tchakpalo.jpg') },
];

export function findBeverageCatalogItem(id: string) {
  return BEVERAGE_CATALOG.find((item) => item.id === id);
}
