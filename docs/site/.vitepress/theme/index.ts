// Vigil's docs theme: VitePress's own, without its web fonts, in the web app's faces (Inter for words, JetBrains Mono
// for code: bundled from the same packages the app ships, so the site fetches nothing off Core), dressed in Vigil's
// colour roles (style.css).
import DefaultTheme from 'vitepress/theme-without-fonts';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './style.css';

export default DefaultTheme;
