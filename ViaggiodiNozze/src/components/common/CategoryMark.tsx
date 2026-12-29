import stay from '../../assets/travel-v2/stay.svg';
import spot from '../../assets/travel-v2/spot.svg';
import food from '../../assets/travel-v2/food.svg';
import compass from '../../assets/travel-v2/compass.svg';
import transport from '../../assets/travel-v2/transport.svg';
import shopping from '../../assets/travel-v2/shopping.svg';

const stamps = { alloggi: stay, tappe: spot, ristoranti: food, attivita: compass, trasporti: transport, shopping };
export type CategoryMarkName = keyof typeof stamps;

/** A decorative, local editorial vignette; the adjacent text supplies the category name. */
export default function CategoryMark({ category, large = false }: { category: CategoryMarkName; large?: boolean }) {
  return <img alt="" aria-hidden="true" width={large ? 56 : 28} height={large ? 56 : 28}
    className={large ? 'hounigo-category-mark hounigo-category-mark-large' : 'hounigo-category-mark'}
    src={stamps[category]} draggable={false} />;
}
