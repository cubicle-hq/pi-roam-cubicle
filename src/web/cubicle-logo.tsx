// Cubicle brand mark (`cubicle_core/apps/dashboard/src/app/icon.svg`), sized to Pi Roam's icon token.

import styles from "./cubicle-logo.module.css";

const cubiclePath =
	"M24 20H118a4 4 0 0 1 4 4V122a4 4 0 0 1-4 4H25a3 3 0 0 1-3-3V118a3 3 0 0 1 3-3H78V75A16 16 0 0 0 62 59H24a4 4 0 0 1-4-4V24a4 4 0 0 1 4-4Z";

/** Cubicle's logo mark, decorative (the kind's title stands beside it). */
export function CubicleLogo() {
	return (
		<svg aria-hidden="true" className={styles.logo} data-cubicle-logo="" viewBox="125 13 120 120">
			<path d={cubiclePath} fill="#b05930" transform="matrix(-1 0 0 1 256 0)" />
		</svg>
	);
}
