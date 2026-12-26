declare module "@novnc/novnc/lib/rfb.js" {
	class RFB extends EventTarget {
		constructor(target: HTMLElement, url: string);
		scaleViewport: boolean;
		compressionLevel: number;
		disconnect(): void;
		focus(): void;
	}
	const client: typeof RFB | { default: typeof RFB };
	export default client;
}
