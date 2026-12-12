import madinah1 from '../../../assets/photos/hotels/madinah-1.jpg';
import madinah2 from '../../../assets/photos/hotels/madinah-2.jpg';
import madinah3 from '../../../assets/photos/hotels/madinah-3.jpg';
import madinah4 from '../../../assets/photos/hotels/madinah-4.jpg';
import makkah1 from '../../../assets/photos/hotels/makkah-1.jpg';
import makkah2 from '../../../assets/photos/hotels/makkah-2.jpg';
import makkah3 from '../../../assets/photos/hotels/makkah-3.jpg';
import makkah4 from '../../../assets/photos/hotels/makkah-4.jpg';
import makkah5 from '../../../assets/photos/hotels/makkah-5.jpg';

/**
 * Photos of buildings in the two cities, from Wikimedia Commons. None is chosen to match a
 * hotel, so the page says they are for illustration. The licences require the credit and the
 * link to the original.
 */
export interface HotelPhotoSource {
  src: string;
  author: string;
  license: string;
  page: string;
}

const commons = (curid: number) => `https://commons.wikimedia.org/w/index.php?curid=${curid}`;

const PHOTOS: Record<'makkah' | 'madinah', HotelPhotoSource[]> = {
  makkah: [
    { src: makkah1, author: 'King Eliot', license: 'CC BY-SA 4.0', page: commons(124706692) },
    { src: makkah2, author: 'King Eliot', license: 'CC BY-SA 4.0', page: commons(124707573) },
    { src: makkah3, author: 'King Eliot', license: 'CC BY-SA 4.0', page: commons(124706691) },
    { src: makkah4, author: 'Sm.mhmk', license: 'CC BY-SA 4.0', page: commons(69031336) },
    { src: makkah5, author: 'King Eliot', license: 'CC BY-SA 4.0', page: commons(124711362) },
  ],
  madinah: [
    { src: madinah1, author: 'Indonesiagood', license: 'CC BY 4.0', page: commons(152048011) },
    { src: madinah2, author: 'Indonesiagood', license: 'CC BY 4.0', page: commons(152048013) },
    { src: madinah3, author: 'Indonesiagood', license: 'CC BY 4.0', page: commons(152048019) },
    {
      src: madinah4,
      author: 'Imam Khairul Annas',
      license: 'CC BY-SA 3.0',
      page: commons(28511097),
    },
  ],
};

export const ALL_PHOTOS = [...PHOTOS.makkah, ...PHOTOS.madinah];

/**
 * Photos are handed out in turn down the list, so neighbouring cards differ and a newly
 * added hotel gets one by itself.
 */
export function photoFor(city: keyof typeof PHOTOS, position: number): HotelPhotoSource {
  const photos = PHOTOS[city];
  return photos[position % photos.length] as HotelPhotoSource;
}
