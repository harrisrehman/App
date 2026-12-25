/** Dev server channel (only set while running the dev server). */
interface ImportMeta {
  readonly hot?: {
    on(event: string, cb: (data: { file?: string }) => void): void;
  };
}

declare module "*.mp3" {
  const src: string;
  export default src;
}

declare module "*.mp3?url" {
  const src: string;
  export default src;
}
