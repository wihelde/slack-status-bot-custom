/// <reference types="vite/client" />

declare module 'virtual:help-docs' {
  const docs: import('./build/helpDocs.mjs').HelpDocs;
  export default docs;
}
