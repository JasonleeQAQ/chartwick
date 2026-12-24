import arrowLeft from 'lucide-static/icons/arrow-left.svg?raw';
import arrowRight from 'lucide-static/icons/arrow-right.svg?raw';
import cols from 'lucide-static/icons/columns-3.svg?raw';
import flag from 'lucide-static/icons/flag.svg?raw';
import flagOff from 'lucide-static/icons/flag-off.svg?raw';
import star from 'lucide-static/icons/star.svg?raw';
import { registerIcons } from '../../ui/icons';

const full = (svg: string): string => svg.replace('fill="none"', 'fill="currentColor"');

registerIcons({ 'star-full': full(star), flag, 'flag-full': full(flag), 'flag-off': flagOff, cols, 'arrow-left': arrowLeft, 'arrow-right': arrowRight });
