/**
 * The share page's entry (share.html; OwnPage.tsx says what Core's own pages share). With JavaScript off none of
 * this runs: the document says so itself, in the words of 'share.noscript', which the build writes into it in both
 * languages.
 */
import '../own.css';
import { mount } from '../OwnPage';
import { SharePage } from './SharePage';
import { locale } from './words';

mount(<SharePage />, locale);
