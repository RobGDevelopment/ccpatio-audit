/**
 * Ambient stubs for storefront plugin Vitest (jsdom) and Playwright audit scripts.
 * Does not affect emitted plugin PHP/JS.
 */

declare module "jsdom" {
  export interface JSDOMOptions {
    url?: string;
    referrer?: string;
    contentType?: string;
    includeNodeLocations?: boolean;
    storageQuota?: number;
    runScripts?: "dangerously" | "outside-only";
    resources?: "usable" | object;
    pretendToBeVisual?: true | boolean;
    beforeParse?: (window: JSDOMWindow) => void;
  }

  export type JSDOMWindow = Window &
    typeof globalThis & {
      W3DViewer?: W3DViewerApi;
      eval: (script: string) => unknown;
      close: () => void;
    };

  export class JSDOM {
    constructor(html?: string, options?: JSDOMOptions);
    readonly window: JSDOMWindow;
    serialize(): string;
  }
}

interface W3DViewerApi {
  applySwatchTexture?(viewer: Element | null, url: string, target?: string): unknown;
  selectMaterialTarget?(...args: unknown[]): unknown;
  boot?(...args: unknown[]): unknown;
  [key: string]: unknown;
}

interface Window {
  W3DViewer?: W3DViewerApi;
  __ccpatioUxPolish?: string;
}
