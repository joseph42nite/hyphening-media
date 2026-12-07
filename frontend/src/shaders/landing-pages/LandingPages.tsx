/* The Kage homepage scene, imported as "@designcodeio/threeui" through the
   alias in frontend/vite.config.js (Scene.jsx). This came from a vendored
   template library of ~50 packaged pages; Kage is the only one this site
   uses, and the others pointed at /landing-pages/*.html files that were never
   shipped, so they were removed. */
import {
  splitTypographyProps,
  usePageTypography,
  type PageTypographyProps,
} from "./pageTypography";
import { LandingPageFrame, type LandingPageProps } from "./LandingPageFrame";
export { LandingPageFrame, applyBackgroundPresentation } from "./LandingPageFrame";
export type { LandingPageFrameProps, LandingPageProps } from "./LandingPageFrame";
import { KAGE_TYPOGRAPHY } from "./pageRecipes";

export function KageLandingPage(props: LandingPageProps & PageTypographyProps) {
  const [type, frame] = splitTypographyProps(props);
  const customization = usePageTypography(KAGE_TYPOGRAPHY, type);
  return <LandingPageFrame {...frame} customization={customization} title="Hyphening Media — Where craft scales into performance" sourceUrl="/landing-pages/kage.html?v=ing-media-20" />;
}
