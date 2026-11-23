import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  const content = mode === 'production';
  const worker = mode === 'worker';
  return {
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      emptyOutDir: content,
      ...(content || worker ? {
        lib: {
          entry: content ? 'src/content.ts' : 'src/services/worker.ts',
          name: 'AIVoiceBriefing',
          formats: ['iife'],
          fileName: () => content ? 'content.js' : 'worker.js',
        },
      } : {
        rollupOptions: { input: 'settings.html' },
      }),
    },
  };
});
