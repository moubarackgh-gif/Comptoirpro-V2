export interface RestaurantCategoryPreset {
  id: string;
  label: string;
  image_url: string;
}

const commons = (file: string, width = 320) =>
  `https://commons.wikimedia.org/wiki/Special:FilePath/${file}?width=${width}`;

/**
 * Photos de cuisine béninoise réutilisables sous CC BY-SA 4.0.
 * Les images sont des photos de catégorie, pas une promesse que chaque plat est identique.
 */
export const RESTAURANT_CATEGORY_PRESETS: RestaurantCategoryPreset[] = [
  {
    id: 'plats-locaux',
    label: 'Plats locaux',
    image_url: commons('Ablo_+_poissons_frits.jpg'),
  },
  {
    id: 'poissons-grillades',
    label: 'Poissons & grillades',
    image_url: commons('Plat_de_piron_au_bar_braisé_@.jpg'),
  },
  {
    id: 'riz-plats-complets',
    label: 'Riz & plats complets',
    image_url: commons('Plat_de_riz_au_piment_au_Bénin.jpg'),
  },
  {
    id: 'snacks-fritures',
    label: 'Snacks & fritures',
    image_url: commons('Alloco_(frites_de_bananes).jpg'),
  },
];

export function getRestaurantCategoryPreset(id: string) {
  return RESTAURANT_CATEGORY_PRESETS.find((item) => item.id === id);
}
