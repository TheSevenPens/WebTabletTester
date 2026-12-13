import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const canvasSelector = 'canvas[aria-label="Drawing canvas"]';
const pageErrors = new WeakMap<Page, string[]>();

async function point(page: Page, x = 80, y = 80) {
    const box = await page.locator(canvasSelector).boundingBox();
    if (!box) throw new Error('Canvas was not mounted');
    return { x: box.x + x, y: box.y + y };
}

async function tap(page: Page) {
    const position = await point(page);
    await page.mouse.click(position.x, position.y);
    await expect.poll(() => pixel(page, 80, 80)).toEqual([0, 0, 0, 255]);
}

async function pixel(page: Page, x: number, y: number) {
    return page.locator(canvasSelector).evaluate(
        (element, position) => {
            const canvas = element as HTMLCanvasElement;
            return Array.from(
                canvas.getContext('2d')!.getImageData(position.x, position.y, 1, 1).data
            );
        },
        { x, y }
    );
}

async function showStats(page: Page) {
    await page.getByRole('button', { name: 'Expand Options panel' }).click();
    await page.getByLabel('Show stroke stats').check();
}

test.beforeEach(async ({ page }) => {
    const errors: string[] = [];
    pageErrors.set(page, errors);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('./');
    await expect(page.locator(canvasSelector)).toBeVisible();
    await expect.poll(() => pixel(page, 400, 400)).toEqual([230, 230, 250, 255]);
});

test.afterEach(async ({ page }) => {
    expect(pageErrors.get(page)).toEqual([]);
});

test('tap, eraser, clear, and background changes preserve layer behavior', async ({ page }) => {
    await tap(page);
    await page.getByRole('button', { name: 'Expand Options panel' }).click();
    await page.getByLabel('Background color').fill('#ffffff');
    await expect.poll(() => pixel(page, 400, 400)).toEqual([255, 255, 255, 255]);
    expect(await pixel(page, 80, 80)).toEqual([0, 0, 0, 255]);
    await page.getByRole('combobox', { name: 'Type', exact: true }).selectOption('ERASER');
    const position = await point(page);
    await page.mouse.click(position.x, position.y);
    await expect.poll(() => pixel(page, 80, 80)).toEqual([255, 255, 255, 255]);
    await page.getByRole('combobox', { name: 'Type', exact: true }).selectOption('MARKER');
    await tap(page);
    await page.getByRole('button', { name: 'CLEAR', exact: true }).click();
    await expect.poll(() => pixel(page, 80, 80)).toEqual([255, 255, 255, 255]);
});

test('editing a field does not clear the drawing, while a shortcut elsewhere does', async ({
    page,
}) => {
    await tap(page);
    const zoom = page.getByRole('spinbutton', { name: 'Zoom %', exact: true });
    await zoom.focus();
    await zoom.press('Backspace');
    await zoom.press('Delete');
    expect(await pixel(page, 80, 80)).toEqual([0, 0, 0, 255]);
    await page.getByRole('button', { name: 'Expand Options panel' }).click();
    await page.getByLabel('Background color').focus();
    await page.keyboard.press('Delete');
    expect(await pixel(page, 80, 80)).toEqual([0, 0, 0, 255]);
    await page.locator(canvasSelector).focus();
    await page.keyboard.press('Control+Backspace');
    expect(await pixel(page, 80, 80)).toEqual([0, 0, 0, 255]);
    await page.keyboard.press('Backspace');
    await expect.poll(() => pixel(page, 80, 80)).toEqual([230, 230, 250, 255]);
    // The zoom field edit above committed 10% on blur; restore the view before drawing again.
    await page.getByRole('button', { name: 'RESET', exact: true }).click();
    await tap(page);
    // After clicking a toolbar button the shortcut still works; focus is on the button, not a field.
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.getByRole('button', { name: 'RESET', exact: true }).click();
    await expect(page.getByRole('button', { name: 'RESET', exact: true })).toBeFocused();
    await page.keyboard.press('Delete');
    await expect.poll(() => pixel(page, 80, 80)).toEqual([230, 230, 250, 255]);
});

test('a pen release with zero pressure leaves no tail past the last contact', async ({ page }) => {
    const start = await point(page, 120, 120);
    const canvas = page.locator(canvasSelector);
    const pen = { pointerId: 9, pointerType: 'pen', isPrimary: true, bubbles: true };
    await canvas.dispatchEvent('pointerdown', {
        ...pen,
        button: 0,
        buttons: 1,
        pressure: 0.6,
        clientX: start.x,
        clientY: start.y,
    });
    await canvas.dispatchEvent('pointerup', {
        ...pen,
        button: 0,
        buttons: 0,
        pressure: 0,
        clientX: start.x + 80,
        clientY: start.y,
    });
    await expect.poll(() => pixel(page, 120, 120)).toEqual([0, 0, 0, 255]);
    expect(await pixel(page, 160, 120)).toEqual([230, 230, 250, 255]);
    await showStats(page);
    await expect(
        page
            .getByRole('region', { name: 'Stroke statistics' })
            .locator('.stat-row')
            .filter({ hasText: 'Completed' })
    ).toHaveText('Completed1');
});

test('button keyboard activation is preserved and zoom is anchored', async ({ page }) => {
    const zoom = page.getByRole('spinbutton', { name: 'Zoom %', exact: true });
    await page.getByRole('button', { name: 'Zoom in' }).focus();
    await page.keyboard.press('Space');
    await expect(zoom).toHaveValue('125');
    await page.getByRole('button', { name: 'RESET', exact: true }).click();
    await expect(zoom).toHaveValue('100');
    const anchor = await point(page, 120, 120);
    await page.mouse.move(anchor.x, anchor.y);
    await page.mouse.wheel(0, -100);
    await expect.poll(() => zoom.inputValue()).not.toBe('100');
    const box = await page.locator(canvasSelector).boundingBox();
    if (!box) throw new Error('Missing canvas');
    expect((anchor.x - box.x) / (box.width / 1920)).toBeCloseTo(120, 1);
});

test('panning uses capture and stops on release', async ({ page }) => {
    const position = await point(page);
    const before = await page.locator(canvasSelector).boundingBox();
    await page.mouse.move(position.x, position.y);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(position.x + 50, position.y + 40);
    await page.mouse.up({ button: 'middle' });
    const after = await page.locator(canvasSelector).boundingBox();
    expect(after!.x - before!.x).toBeCloseTo(50);
    expect(after!.y - before!.y).toBeCloseTo(40);
    await page.mouse.move(position.x + 80, position.y + 80);
    expect((await page.locator(canvasSelector).boundingBox())!.x).toBeCloseTo(after!.x);
    expect(await pixel(page, 80, 80)).toEqual([230, 230, 250, 255]);
});

test('a pen stroke with only the barrel button bit still draws', async ({ page }) => {
    // Wacom pens in Chromium report a held barrel switch as buttons=2 with no tip bit.
    const start = await point(page, 120, 120);
    const canvas = page.locator(canvasSelector);
    const pen = { pointerId: 7, pointerType: 'pen', isPrimary: true, bubbles: true };
    await canvas.dispatchEvent('pointerdown', {
        ...pen,
        button: 2,
        buttons: 2,
        pressure: 0.6,
        clientX: start.x,
        clientY: start.y,
    });
    await canvas.dispatchEvent('pointermove', {
        ...pen,
        buttons: 2,
        pressure: 0.7,
        clientX: start.x + 40,
        clientY: start.y,
    });
    await canvas.dispatchEvent('pointerup', {
        ...pen,
        button: 2,
        buttons: 0,
        pressure: 0,
        clientX: start.x + 40,
        clientY: start.y,
    });
    await expect.poll(() => pixel(page, 120, 120)).toEqual([0, 0, 0, 255]);
    await expect.poll(() => pixel(page, 160, 120)).toEqual([0, 0, 0, 255]);
    await showStats(page);
    await expect(
        page
            .getByRole('region', { name: 'Stroke statistics' })
            .locator('.stat-row')
            .filter({ hasText: 'Completed' })
    ).toHaveText('Completed1');
});

// Script-made pen events, in canvas coordinates. A move may carry a coalesced batch: an
// untrusted event's own list is empty, so the batch is put in place of getCoalescedEvents.
type PenStep = {
    type: string;
    x: number;
    y: number;
    buttons: number;
    pressure: number;
    button?: number;
};
async function pen(page: Page, steps: (PenStep | PenStep[])[], pointerType = 'pen') {
    const box = await page.locator(canvasSelector).boundingBox();
    if (!box) throw new Error('Canvas was not mounted');
    await page.locator(canvasSelector).evaluate(
        (element, { steps, left, top, pointerType }) => {
            const make = (step: PenStep) =>
                new PointerEvent(step.type, {
                    bubbles: true,
                    pointerId: 7,
                    pointerType,
                    isPrimary: true,
                    button: step.button ?? -1,
                    buttons: step.buttons,
                    pressure: step.pressure,
                    clientX: left + step.x,
                    clientY: top + step.y,
                });
            for (const step of steps) {
                if (Array.isArray(step)) {
                    const batch = step.map(make);
                    const outer = make(step[step.length - 1]);
                    Object.defineProperty(outer, 'getCoalescedEvents', { value: () => batch });
                    element.dispatchEvent(outer);
                } else element.dispatchEvent(make(step));
            }
        },
        { steps, left: box.x, top: box.y, pointerType }
    );
}
const move = (x: number, y: number, buttons: number, pressure: number): PenStep => ({
    type: 'pointermove',
    x,
    y,
    buttons,
    pressure,
});
const paper = [230, 230, 250, 255];
const ink = [0, 0, 0, 255];

async function completedStrokes(page: Page) {
    await showStats(page);
    return page
        .getByRole('region', { name: 'Stroke statistics' })
        .locator('.stat-row')
        .filter({ hasText: 'Completed' });
}

test('barrel pressed in the air, then the tip touches: the stroke starts on the move', async ({
    page,
}) => {
    await pen(page, [
        move(100, 200, 0, 0),
        { type: 'pointerdown', x: 100, y: 200, buttons: 2, pressure: 0, button: 2 },
        move(140, 200, 2, 0),
        move(180, 200, 2, 0.6),
        move(260, 200, 2, 0.6),
        { type: 'pointerup', x: 260, y: 200, buttons: 0, pressure: 0, button: 2 },
    ]);
    await expect.poll(() => pixel(page, 220, 200)).toEqual(ink);
    expect(await pixel(page, 120, 200)).toEqual(paper);
    await expect(await completedStrokes(page)).toHaveText('Completed1');
});

test('lifting with the barrel held and touching again makes two strokes with no bridge', async ({
    page,
}) => {
    await pen(page, [
        move(100, 200, 0, 0),
        { type: 'pointerdown', x: 100, y: 200, buttons: 2, pressure: 0.6, button: 2 },
        move(180, 200, 2, 0.6),
        move(220, 260, 2, 0),
        move(300, 260, 2, 0),
        move(340, 200, 2, 0.6),
        move(420, 200, 2, 0.6),
        { type: 'pointerup', x: 420, y: 200, buttons: 0, pressure: 0, button: 2 },
    ]);
    await expect.poll(() => pixel(page, 140, 200)).toEqual(ink);
    await expect.poll(() => pixel(page, 380, 200)).toEqual(ink);
    expect(await pixel(page, 260, 200)).toEqual(paper);
    expect(await pixel(page, 260, 260)).toEqual(paper);
    await expect(await completedStrokes(page)).toHaveText('Completed2');
});

test('contact changes inside one coalesced batch are handled in order', async ({ page }) => {
    // One move carries: contact, lift, contact again. Only the outer event has no contact,
    // so judging by the outer event alone would drop the first contact samples.
    await pen(page, [
        move(100, 300, 0, 0),
        [
            move(110, 300, 1, 0.6),
            move(190, 300, 1, 0.6),
            move(200, 330, 0, 0),
            move(240, 300, 1, 0.6),
            move(320, 300, 1, 0.6),
            move(330, 330, 0, 0),
        ],
    ]);
    await expect.poll(() => pixel(page, 150, 300)).toEqual(ink);
    await expect.poll(() => pixel(page, 280, 300)).toEqual(ink);
    expect(await pixel(page, 215, 300)).toEqual(paper);
    await expect(await completedStrokes(page)).toHaveText('Completed2');
});

test('a mouse dragged in with its button down does not start a stroke', async ({ page }) => {
    await pen(page, [move(100, 200, 1, 0.5), move(200, 200, 1, 0.5)], 'mouse');
    await page.waitForTimeout(50);
    expect(await pixel(page, 150, 200)).toEqual(paper);
});

test('a stroke released outside the canvas is finalized once', async ({ page }) => {
    const position = await point(page);
    await page.mouse.move(position.x, position.y);
    await page.mouse.down();
    await page.mouse.move(5, 5);
    await page.mouse.up();
    await showStats(page);
    const completed = page
        .getByRole('region', { name: 'Stroke statistics' })
        .locator('.stat-row')
        .filter({ hasText: 'Completed' });
    await expect(completed).toHaveText('Completed1');
    const next = await point(page, 350, 350);
    await page.mouse.move(next.x, next.y);
    expect(await pixel(page, 350, 350)).toEqual([230, 230, 250, 255]);
});

test('focus leaving the canvas mid-stroke does not cancel the captured stroke', async ({
    page,
}) => {
    const position = await point(page);
    await page.mouse.move(position.x, position.y);
    await page.mouse.down();
    await page.mouse.move(position.x + 40, position.y);
    // A second finger tapping a control, or Tab, moves focus while the pointer stays captured.
    // Real blur events do not bubble; Playwright defaults bubbles to true, which would reach window.
    await page.locator(canvasSelector).dispatchEvent('blur', { bubbles: false });
    await page.mouse.move(position.x + 80, position.y);
    await page.mouse.up();
    // The start dab stays and the stroke completes; a cancel would count it as cancelled instead.
    await expect.poll(() => pixel(page, 80, 80)).toEqual([0, 0, 0, 255]);
    await showStats(page);
    const panel = page.getByRole('region', { name: 'Stroke statistics' });
    await expect(panel.locator('.stat-row').filter({ hasText: 'Completed' })).toHaveText(
        'Completed1'
    );
    await expect(panel.locator('.stat-row').filter({ hasText: 'Cancelled' })).toHaveText(
        'Cancelled0'
    );
});

for (const termination of ['pointercancel', 'lostpointercapture', 'blur'] as const) {
    test(`${termination} cancels the active stroke without counting a completed stroke`, async ({
        page,
    }) => {
        const position = await point(page);
        await page.mouse.move(position.x, position.y);
        await page.mouse.down();
        if (termination === 'blur')
            await page.evaluate(() => window.dispatchEvent(new Event('blur')));
        else
            await page
                .locator(canvasSelector)
                .dispatchEvent(termination, { pointerId: 1, pointerType: 'mouse' });
        await page.mouse.up();
        await showStats(page);
        const panel = page.getByRole('region', { name: 'Stroke statistics' });
        await expect(panel.locator('.stat-row').filter({ hasText: 'Cancelled' })).toHaveText(
            'Cancelled1'
        );
        await expect(panel.locator('.stat-row').filter({ hasText: 'Completed' })).toHaveText(
            'Completed0'
        );
    });
}

test('statistics are collected while hidden', async ({ page }) => {
    await tap(page);
    await showStats(page);
    const panel = page.getByRole('region', { name: 'Stroke statistics' });
    await expect(panel.locator('.stat-row').filter({ hasText: 'Completed' })).toHaveText(
        'Completed1'
    );
    await expect(
        panel.locator('.stat-row').filter({ hasText: 'Samples', hasNotText: 'Samples/sec' })
    ).toHaveText('Samples2');
});

test('processing reset preserves options and the curve preview updates', async ({ page }) => {
    await showStats(page);
    await page.getByLabel('Erase on stroke start').check();
    await page.getByRole('button', { name: 'Expand Processing panel' }).click();
    const curve = page.locator('.curve-graph');
    const before = await curve.evaluate((element) => (element as HTMLCanvasElement).toDataURL());
    const input = page.getByRole('spinbutton', { name: 'Pressure curve' });
    await input.fill('0.5');
    await input.press('Tab');
    await expect
        .poll(() => curve.evaluate((element) => (element as HTMLCanvasElement).toDataURL()))
        .not.toBe(before);
    await page.getByRole('button', { name: 'RESET PROCESSING' }).click();
    await expect(input).toHaveValue('0.00');
    await expect(page.getByLabel('Erase on stroke start')).toBeChecked();
    await expect(page.getByLabel('Show stroke stats')).toBeChecked();
});

test('numeric action controls work with keyboard navigation', async ({ page }) => {
    await page.getByRole('button', { name: 'Expand Processing panel' }).click();
    const actions = page.getByLabel('Actions for Position smoothing');
    await actions.focus();
    await page.keyboard.press('Enter');
    const maximum = page.getByRole('button', { name: 'Maximum', exact: true }).first();
    await maximum.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('spinbutton', { name: 'Position smoothing' })).toHaveValue('0.999');
});

test('save exports the full document as a PNG', async ({ page }) => {
    await tap(page);
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'SAVE', exact: true }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^TabletTester_Untitled_\d{8}_\d{6}\.png$/);
    const path = await download.path();
    if (!path) throw new Error('Missing downloaded PNG');
    const bytes = await readFile(path);
    expect(bytes.subarray(1, 4).toString()).toBe('PNG');
    expect(bytes.readUInt32BE(16)).toBe(1920);
    expect(bytes.readUInt32BE(20)).toBe(1080);
    await expect(page.getByRole('status')).toHaveText('PNG download started.');
});

test('copy reports unsupported or denied clipboard access', async ({ page }) => {
    await page.evaluate(() =>
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    );
    await page.getByRole('button', { name: 'COPY', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Image copy is unavailable');
    await page.evaluate(() =>
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { write: () => Promise.reject(new Error('Permission denied')) },
        })
    );
    await page.getByRole('button', { name: 'COPY', exact: true }).click();
    await expect(page.getByRole('status')).toHaveText('Copy failed: Permission denied');
});

test('narrow screens retain reachable toolbar and sidebar controls', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.getByRole('button', { name: 'Expand Options panel' }).click();
    await expect(page.getByLabel('Show stroke stats')).toBeVisible();
    await page.getByRole('button', { name: 'Expand Processing panel' }).click();
    await page.getByRole('spinbutton', { name: 'Pressure smoothing' }).scrollIntoViewIfNeeded();
    await expect(page.getByRole('spinbutton', { name: 'Pressure smoothing' })).toBeVisible();
    const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(overflow).toBe(false);
    await page.screenshot({ path: testInfo.outputPath('narrow.png') });
});

test('Space drag pans and blur releases the pan key', async ({ page }) => {
    const position = await point(page);
    // Nothing focused: Space still enters pan mode because no control would consume it.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.down('Space');
    await page.mouse.move(position.x, position.y);
    await page.mouse.down();
    await page.mouse.move(position.x + 40, position.y + 20);
    await page.mouse.up();
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.keyboard.up('Space');
    expect(await pixel(page, 80, 80)).toEqual([230, 230, 250, 255]);
    await tap(page);
});

test('clipboard exports transparent foreground or an opaque composite', async ({
    page,
    context,
}) => {
    // Chromium's idle PNG encoder allows 1s to start plus 5.7s to finish before falling back.
    // The default 5s assertion timeout can expire while a valid export is still pending.
    // https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/html/canvas/canvas_async_blob_creator.cc
    const exportExpect = expect.configure({ timeout: 10_000 });
    await tap(page);
    // Exercise the browser's write/read lifecycle, including its promised PNG data.
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const copiedPixels = () =>
        page.evaluate(async () => {
            const items = await navigator.clipboard.read();
            const blob = await items[0].getType('image/png');
            const bitmap = await createImageBitmap(blob);
            try {
                const image = document.createElement('canvas');
                image.width = bitmap.width;
                image.height = bitmap.height;
                const ctx = image.getContext('2d')!;
                ctx.drawImage(bitmap, 0, 0);
                return {
                    width: bitmap.width,
                    height: bitmap.height,
                    backgroundAlpha: ctx.getImageData(400, 400, 1, 1).data[3],
                    strokeAlpha: ctx.getImageData(80, 80, 1, 1).data[3],
                };
            } finally {
                bitmap.close();
            }
        });
    await page.getByRole('button', { name: 'COPY', exact: true }).click();
    await exportExpect(page.getByRole('status')).toHaveText('Image copied to clipboard.');
    await exportExpect.poll(copiedPixels).toEqual({
        width: 1920,
        height: 1080,
        backgroundAlpha: 0,
        strokeAlpha: 255,
    });
    await page.getByRole('button', { name: 'COPY w/ BK', exact: true }).click();
    await exportExpect.poll(copiedPixels).toEqual({
        width: 1920,
        height: 1080,
        backgroundAlpha: 255,
        strokeAlpha: 255,
    });
    await expect(page.getByRole('status')).toHaveText('Image copied to clipboard.');
});

test.describe('high DPI', () => {
    test.use({ deviceScaleFactor: 2 });
    test('Fit preserves pointer-to-document mapping', async ({ page }) => {
        await page.getByRole('button', { name: 'FIT', exact: true }).click();
        const box = await page.locator(canvasSelector).boundingBox();
        if (!box) throw new Error('Missing canvas');
        const scale = box.width / 1920;
        await page.mouse.click(box.x + 200 * scale, box.y + 200 * scale);
        await expect.poll(() => pixel(page, 200, 200)).toEqual([0, 0, 0, 255]);
    });
});
