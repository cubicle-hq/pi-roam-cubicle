// Web facet of `cubicle.boxes`: registers `CubicleAccount`, `CubicleBox` and `CubicleProject` pages and translations.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { Components, ComputerIcon, componentOf, thingPage } from "@earendil-works/pi-roam/v1/web";
import { ComposerFooterView, SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { CubicleAccount, CubicleBox, CubiclePreview, CubiclePreviewView, CubicleProject } from "./contract.ts";
import { messages } from "./messages.ts";
import { AccountSettings } from "./web/account-settings.tsx";
import { BoxMake } from "./web/box-make.tsx";
import { BoxSettings } from "./web/box-settings.tsx";
import { ComposerFooter } from "./web/composer-footer.tsx";
import { CubicleLogo } from "./web/cubicle-logo.tsx";
import { DesktopPane, DesktopPart } from "./web/desktop.tsx";
import { registerDevicePicker } from "./web/device-picker.tsx";
import { PreviewIcon } from "./web/preview-icon.tsx";
import { PreviewMake } from "./web/preview-make.tsx";
import { PREVIEW_READ, PreviewScreen } from "./web/preview-view.tsx";
import { PROJECT_READ, ProjectSettingsPart } from "./web/project-settings.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, CubicleAccount, {
		title: messages.message("accountTitle"),
		icon: CubicleLogo,
		views: [],
		configuration: true,
		settings: { component: AccountSettings },
	});
	thingPage(self, CubicleBox, {
		title: messages.message("boxTitle"),
		icon: CubicleLogo,
		views: [],
		configuration: true,
		make: { component: BoxMake },
		settings: { component: BoxSettings },
	});
	thingPage(self, CubicleProject, {
		title: messages.message("projectTitle"),
		icon: CubicleLogo,
		views: [],
		configuration: true,
		settings: { component: ProjectSettingsPart, read: PROJECT_READ },
	});
	thingPage(self, CubiclePreview, {
		title: messages.message("previewTitle"),
		make: { component: PreviewMake },
		icon: PreviewIcon,
		views: [
			{
				id: CubiclePreviewView,
				title: messages.message("previewViewTitle"),
				area: "main",
				component: PreviewScreen,
				read: PREVIEW_READ,
				keepMounted: true,
			},
		],
	});
	self.contribute(SessionParts, [
		sidePart({
			token: DesktopPart,
			title: messages.message("desktop"),
			icon: ComputerIcon,
			component: DesktopPane,
			keepMounted: true,
		}),
	]);
	self.contribute(Components, [
		componentOf(ComposerFooterView, ComposerFooter, { replaces: true }),
		registerDevicePicker(self),
	]);
	self.contribute(Translations, messages.translations);
});
