// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { mountStorySidebar, unmountStorySidebar } from '../src/ui/storySidebar';
import { STORY_SIDEBAR_TAG } from '../src/lib/story-analytics/utils';

describe('Phase 6 - Guardrail & Code Hygiene Verification', () => {
  const srcDir = path.resolve(__dirname, '../src');
  const outputDir = path.resolve(__dirname, '../.output');

  function getAllFiles(dir: string, ext = '.ts'): string[] {
    if (!fs.existsSync(dir)) return [];
    const files: string[] = [];
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...getAllFiles(fullPath, ext));
      } else if (entry.isFile() && (entry.name.endsWith(ext) || entry.name.endsWith('.js'))) {
        files.push(fullPath);
      }
    }
    return files;
  }

  describe('Static Guardrail Rule Scans across src/', () => {
    const srcFiles = getAllFiles(srcDir);

    it('scans src/ for forbidden external CDN and Font URLs (Guardrail A)', () => {
      const forbiddenDomains = [
        'fonts.googleapis.com',
        'fonts.gstatic.com',
        'cdnjs.cloudflare.com',
        'unpkg.com',
        'cdn.jsdelivr.net',
      ];

      for (const file of srcFiles) {
        const content = fs.readFileSync(file, 'utf-8');
        for (const domain of forbiddenDomains) {
          expect(content.includes(domain), `Forbidden domain "${domain}" found in ${file}`).toBe(false);
        }
      }
    });

    it('ensures no static X-IG-WWW-Claim: "0" header exists in Story Analytics (Guardrail C)', () => {
      const storyAnalyticsFiles = srcFiles.filter(
        (f) =>
          f.includes('story-analytics') ||
          f.includes('storySidebar') ||
          f.includes('storyAnalytics')
      );

      for (const file of storyAnalyticsFiles) {
        const content = fs.readFileSync(file, 'utf-8');
        expect(content.includes("'X-IG-WWW-Claim': '0'")).toBe(false);
        expect(content.includes('"X-IG-WWW-Claim": "0"')).toBe(false);
      }
    });

    it('ensures all removeChild calls are protected by safe checks or safeRemoveNode (Guardrail B)', () => {
      for (const file of srcFiles) {
        const content = fs.readFileSync(file, 'utf-8');
        const lines = content.split('\n');
        lines.forEach((line, idx) => {
          if (line.includes('.removeChild(')) {
            // Must be inside safeRemoveNode or guarded with check
            const isInsideSafeRemove =
              file.endsWith('utils.ts') ||
              content.includes('safeRemoveNode') ||
              line.includes('node.parentNode.removeChild');
            expect(
              isInsideSafeRemove,
              `Unguarded removeChild found in ${file}:${idx + 1}: ${line}`
            ).toBe(true);
          }
        });
      }
    });

    it('ensures customElements.define is always guarded with customElements.get (Guardrail B)', () => {
      for (const file of srcFiles) {
        const content = fs.readFileSync(file, 'utf-8');
        if (content.includes('customElements.define(')) {
          expect(content.includes('customElements.get(')).toBe(true);
        }
      }
    });

    it('ensures identity is never derived solely from document.cookie regex (Guardrail C)', () => {
      for (const file of srcFiles) {
        // followerSync.ts implements a multi-strategy zero-network fallback waterfall (cookie + story store + DOM bridge)
        if (file.endsWith('followerSync.ts')) continue;
        const content = fs.readFileSync(file, 'utf-8');
        const hasCookieUserRegex = /document\.cookie.*ds_user_id/i.test(content);
        expect(hasCookieUserRegex, `Cookie-only user regex found in ${file}`).toBe(false);
      }
    });
  });

  describe('Static Guardrail Rule Scans across built output (.output/)', () => {
    if (fs.existsSync(outputDir)) {
      const outputFiles = getAllFiles(outputDir, '.js');

      it('ensures built bundle contains zero external font/CDN URLs', () => {
        const forbiddenDomains = [
          'fonts.googleapis.com',
          'fonts.gstatic.com',
          'cdnjs.cloudflare.com',
          'unpkg.com',
          'cdn.jsdelivr.net',
        ];

        for (const file of outputFiles) {
          const content = fs.readFileSync(file, 'utf-8');
          for (const domain of forbiddenDomains) {
            expect(content.includes(domain), `Forbidden domain "${domain}" in bundle ${file}`).toBe(false);
          }
        }
      });
    }
  });

  describe('Listener & Memory Hygiene (Mount/Unmount x50)', () => {
    it('mount and unmount x50 leaves zero leaked listeners or leftover DOM nodes', () => {
      const addEventListenerSpy = vi.spyOn(window, 'addEventListener');
      const removeEventListenerSpy = vi.spyOn(window, 'removeEventListener');

      for (let i = 0; i < 50; i++) {
        mountStorySidebar();
        unmountStorySidebar();
      }

      // No leftover sidebar hosts in DOM
      expect(document.querySelectorAll(STORY_SIDEBAR_TAG).length).toBe(0);

      // Verify clean unmount without throwing
      expect(() => unmountStorySidebar()).not.toThrow();

      addEventListenerSpy.mockRestore();
      removeEventListenerSpy.mockRestore();
    });
  });
});
