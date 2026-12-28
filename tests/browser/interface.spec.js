import { expect, test } from '@playwright/test';

const requestHeaders = { 'X-Requested-With': 'custom-plex' };

async function expectCompact(button) {
  const box = await button.boundingBox();
  expect(box).not.toBeNull();
  expect(box.width).toBeLessThanOrEqual(36);
  expect(box.height).toBeLessThanOrEqual(36);
}

async function expectTooltip(button, text) {
  await button.hover();
  await expect.poll(() => button.evaluate(element => ({
    content: getComputedStyle(element, '::after').content,
    opacity: getComputedStyle(element, '::after').opacity,
  }))).toEqual({ content: `"${text}"`, opacity: '1' });
}

test('compact controls, descriptions, and movie resume work in a browser', async ({ page, request }) => {
  let albumId;
  try {
    await page.goto('/desktop');
    await page.getByRole('button', { name: /Parents/ }).click();
    await page.getByLabel('Parents password').fill('browser-test-password');
    await page.getByRole('button', { name: 'Unlock collection' }).click();

    const movie = page.locator('article.movie').filter({ hasText: 'Browser-Test' });
    await expect(movie).toBeVisible();
    const renameMovie = movie.getByRole('button', { name: 'Rename Browser-Test' });
    const imageMovie = movie.getByRole('button', { name: 'Add or change image for Browser-Test' });
    await expectCompact(renameMovie);
    await expectCompact(imageMovie);
    await expectTooltip(renameMovie, 'Rename movie');

    await movie.getByRole('button', { name: 'Play Browser-Test' }).click();
    const video = page.locator('#video');
    await expect.poll(() => video.evaluate(element => element.readyState)).toBeGreaterThanOrEqual(1);
    const dimensions = await video.evaluate(element => `${element.videoWidth} × ${element.videoHeight}`);
    await expect(page.locator('#video-resolution')).toHaveText(`Video resolution: ${dimensions}`);
    const saved = page.waitForResponse(response =>
      response.url().includes('/progress') && response.request().method() === 'POST' && response.status() === 204
    );
    await video.evaluate(element => {
      element.currentTime = 12;
      element.dispatchEvent(new Event('pause'));
    });
    await saved;
    await page.getByRole('button', { name: 'Close player' }).click();
    await expect(movie.getByText('Resume at 0:12')).toBeVisible();

    await movie.getByRole('button', { name: 'Play Browser-Test' }).click();
    await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThan(11);
    await page.getByRole('button', { name: 'Close player' }).click();

    const move = movie.getByRole('button', { name: 'Move Browser-Test to folder' });
    await expectCompact(move);
    await move.click();
    const folderName = page.getByLabel('Folder name', { exact: true });
    await folderName.fill('Weekend episodes');
    await page.getByRole('button', { name: 'Save folder' }).click();
    const folder = page.getByRole('button', { name: 'Weekend episodes 1 title' });
    await expect(folder).toBeVisible();
    await expect(movie).toHaveCount(0);
    const folderCard = page.locator('.movie-folder');
    const uploadFolderCover = folderCard.getByRole('button', { name: /Add or change folder image/ });
    const imageData = await page.evaluate(() => document.createElement('canvas').toDataURL('image/png').split(',')[1]);
    const fileChooser = page.waitForEvent('filechooser');
    await uploadFolderCover.click();
    await (await fileChooser).setFiles({
      name: 'folder.png', mimeType: 'image/png', buffer: Buffer.from(imageData, 'base64'),
    });
    await expect.poll(() => folder.locator('img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Scan library' }).click();
    await expect(page.locator('#status')).toContainText('Library updated');
    await expect.poll(() => folder.locator('img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
    await folderCard.getByRole('button', { name: /Remove folder image/ }).click();
    await expect(folder.locator('img')).toHaveCount(0);
    await folder.click();
    await expect(movie.getByRole('button', { name: 'Play Browser-Test' })).toBeVisible();
    await move.click();
    await folderName.fill('');
    await page.getByRole('button', { name: 'Save folder' }).click();
    await expect(movie).toBeVisible();
    await expect(folder).toHaveCount(0);

    await page.getByRole('button', { name: 'Switch profile' }).click();
    await page.getByRole('button', { name: /Photo Album/ }).click();
    await page.getByLabel('New album name').fill('Browser verification album');
    await page.getByRole('button', { name: 'Create album' }).click();
    await page.getByRole('button', { name: 'All albums' }).click();

    const albums = await request.get('/api/albums');
    expect(albums.ok()).toBeTruthy();
    albumId = (await albums.json()).find(album => album.name === 'Browser verification album').id;
    const album = page.locator('article.album-card').filter({ hasText: 'Browser verification album' });
    const renameAlbum = album.getByRole('button', { name: 'Rename Browser verification album' });
    const describeAlbum = album.getByRole('button', { name: 'Edit description for Browser verification album' });
    await expectCompact(renameAlbum);
    await expectCompact(describeAlbum);
    await expectTooltip(describeAlbum, 'Edit description');
    await describeAlbum.click();
    await page.getByRole('textbox', { name: 'Description', exact: true }).fill('A description saved through the browser.');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(album.getByText('A description saved through the browser.')).toBeVisible();

    const uploadStatus = await page.evaluate(async id => {
      const canvas = document.createElement('canvas'); canvas.width = 8; canvas.height = 8;
      const context = canvas.getContext('2d'); context.fillStyle = '#286496'; context.fillRect(0, 0, 8, 8);
      const image = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      return (await fetch(`/api/albums/${id}/photos?name=browser.png`, {
        method: 'POST',
        headers: { 'Content-Type': 'image/png', 'X-Requested-With': 'custom-plex' },
        body: image,
      })).status;
    }, albumId);
    expect(uploadStatus).toBe(201);
    await album.getByRole('button', { name: 'Open Browser verification album' }).click();
    const photoTile = page.getByRole('button', { name: 'browser.png' });
    await expect(photoTile).toBeVisible();
    await photoTile.click();
    const renamePhoto = page.getByRole('button', { name: 'Rename photo' });
    const movePhoto = page.getByRole('button', { name: 'Move photo to another album' });
    const deletePhoto = page.getByRole('button', { name: 'Delete photo' });
    for (const control of [renamePhoto, movePhoto, deletePhoto]) await expectCompact(control);
    await expectTooltip(movePhoto, 'Move to album');
    const photoDescription = page.getByRole('textbox', { name: 'Photo description' });
    await expect(photoDescription).toBeVisible();
    await photoDescription.fill('A photo description saved through the browser.');
    await page.getByRole('button', { name: 'Save description' }).click();
    await expect(page.getByText('Description saved.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close photo' }).click();
    await photoTile.click();
    await expect(photoDescription).toHaveValue('A photo description saved through the browser.');
  } finally {
    if (albumId) {
      await request.delete(`/api/albums/${albumId}`, { headers: requestHeaders });
    }
  }
});

async function openParentsLibrary(page) {
  await page.goto('/desktop');
  await page.getByRole('button', { name: /Parents/ }).click();
  await page.getByLabel('Parents password').fill('browser-test-password');
  await page.getByRole('button', { name: 'Unlock collection' }).click();
}

test('DVD squeeze fits 4:3 and remembers each movie across page reloads', async ({ page }) => {
  await page.route('**/progress', route => route.fulfill({ status: 204 }));
  await openParentsLibrary(page);
  const dvd = page.getByRole('button', { name: 'Play Browser-DVD' });
  const other = page.getByRole('button', { name: 'Play Browser-Test' });
  const close = page.getByRole('button', { name: 'Close player' });
  const squeeze = page.getByRole('button', { name: 'Squeeze to 4:3' });
  const video = page.locator('#video');
  const resolution = page.locator('#video-resolution');
  const settings = page.getByRole('button',{name:'Playback settings'});
  const openSettings = async () => { await settings.click(); await expect(page.locator('#player-settings')).toBeVisible(); };

  await dvd.click();
  await openSettings();
  await expect(resolution).toHaveText('Video resolution: 854 × 480');
  await expect(squeeze).toHaveAttribute('aria-pressed', 'false');
  await squeeze.click();
  await expect(squeeze).toHaveAttribute('aria-pressed', 'true');
  const { width, height } = await video.boundingBox();
  expect(width / height).toBeCloseTo(4 / 3, 2);
  await close.click();

  await other.click();
  await openSettings();
  await expect(resolution).toHaveText('Video resolution: 320 × 240');
  await expect(squeeze).toBeHidden();
  // Simulate the odd-width metadata without requiring an odd-width H.264 fixture.
  await video.evaluate(element => {
    Object.defineProperties(element, {
      videoWidth: { configurable: true, value: 853 },
      videoHeight: { configurable: true, value: 480 },
    });
    element.dispatchEvent(new Event('resize'));
  });
  await expect(resolution).toHaveText('Video resolution: 853 × 480');
  await expect(squeeze).toHaveAttribute('aria-pressed', 'false');
  await squeeze.click();
  await expect(squeeze).toHaveAttribute('aria-pressed', 'true');

  await page.reload();
  await page.getByRole('button', { name: /Parents/ }).click();
  await dvd.click();
  await openSettings();
  await expect(squeeze).toHaveAttribute('aria-pressed', 'true');
  await squeeze.click();
  await close.click();
  await dvd.click();
  await openSettings();
  await expect(squeeze).toHaveAttribute('aria-pressed', 'false');
  await expect(video).not.toHaveClass(/squeezed/);
  await close.click();
});

test('movie rating editor saves custom labels and stars and clears them independently', async ({ page }) => {
  await openParentsLibrary(page);
  const movie = page.locator('article.movie').filter({ hasText: 'Browser-DVD' });
  const edit = movie.getByRole('button', { name: 'Edit rating for Browser-DVD' });
  const label = page.getByLabel('Labels', { exact: true });
  const stars = page.getByLabel('Rating', { exact: true });
  const save = page.locator('#rating-dialog').getByRole('button', { name: 'Save', exact: true });
  const customRating = movie.getByText('Labels: Family favorite', { exact: true });
  const fourStars = movie.getByRole('img', { name: '4 out of 5 stars' });

  await edit.click();
  await label.fill('Family favorite');
  await stars.selectOption('4');
  await save.click();
  await expect(customRating).toBeVisible();
  await expect(fourStars).toHaveText('★★★★☆');

  await page.getByRole('button', { name: 'Scan library' }).click();
  await expect(page.locator('#status')).toContainText('Library updated');
  await edit.click();
  await expect(label).toHaveValue('Family favorite');
  await expect(stars).toHaveValue('4');
  await stars.selectOption('0');
  await save.click();
  await expect(fourStars).toHaveCount(0);
  await expect(customRating).toBeVisible();

  await edit.click();
  await label.fill('');
  await stars.selectOption('1');
  await save.click();
  await expect(customRating).toHaveCount(0);
  await expect(movie.getByRole('img', { name: '1 out of 5 stars' })).toHaveText('★☆☆☆☆');
});

test('homepage slideshow selects albums, plays, pauses, wraps, and enters native fullscreen', async ({ page, request }) => {
  const ids = [];
  try {
    await page.goto('/desktop');
    await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
    await expect(page.locator('#slide-status')).toContainText('No photos selected');
    await expect(page.locator('#slide-pause')).toBeDisabled();
    await page.getByRole('button', { name: 'Close slideshow' }).click();
    for (const name of ['Slideshow memories', 'Excluded memories']) {
      const response = await request.post('/api/albums', { headers: requestHeaders, data: { name } });
      const album = await response.json(); ids.push(album.id);
      // Real image bytes, served by the application's preview endpoint.
      await page.evaluate(async id => {
        const canvas = document.createElement('canvas'); canvas.width = 20; canvas.height = 10;
        for (const name of ['first.png', 'second.png']) {
          const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
          const response = await fetch(`/api/albums/${id}/photos?name=${name}`, {
            method: 'POST', headers: { 'X-Requested-With': 'custom-plex' }, body: blob,
          });
          if (!response.ok) throw new Error('Fixture upload failed');
        }
      }, album.id);
    }
    await page.getByRole('button', { name: /Photo Album/ }).click();
    const choice = page.getByRole('checkbox', { name: 'Use Slideshow memories in slideshow', exact: true });
    await choice.check();
    await expect(choice).toBeEnabled();
    await page.reload();
    await page.getByRole('button', { name: /Photo Album/ }).click();
    await expect(choice).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Use Excluded memories in slideshow' })).not.toBeChecked();
    await page.getByRole('button', { name: 'Switch profile' }).click();
    await page.clock.install();
    await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
    await expect(page.locator('#slide-status')).toHaveText('1 of 2');
    await expect.poll(() => page.locator('#slide-image').evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    await page.clock.fastForward(5000);
    await expect(page.locator('#slide-status')).toHaveText('2 of 2');
    await page.getByRole('button', { name: 'Pause slideshow', exact: true }).click();
    await page.clock.fastForward(15000);
    await expect(page.locator('#slide-status')).toHaveText('2 of 2');
    await page.getByRole('button', { name: 'Next slide', exact: true }).click();
    await expect(page.locator('#slide-status')).toHaveText('1 of 2');
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('#slide-status')).toHaveText('2 of 2');
    await page.getByRole('button', { name: 'Resume slideshow', exact: true }).click();
    await page.clock.fastForward(5000);
    await expect(page.locator('#slide-status')).toHaveText('1 of 2');
    await page.getByRole('button', { name: 'Enter fullscreen', exact: true }).click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe('slideshow-screen');
    await expect(page.locator('#slide-image')).toHaveJSProperty('naturalWidth', 20);
    await expect(page.locator('#slide-caption')).not.toBeVisible();
    await expect(page.locator('.slideshow-controls')).not.toBeVisible();
    await expect(page.getByRole('button', { name: 'Close slideshow' })).not.toBeVisible();
    const bounds = await page.locator('#slide-image').boundingBox();
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    expect(bounds).toEqual({ x: 0, y: 0, ...viewport });
    await expect(page.getByRole('button', { name: 'Exit fullscreen', exact: true })).toHaveText('×');
    await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).click();
    await expect(page.locator('#slideshow-player')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Enter fullscreen', exact: true })).toBeFocused();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.locator('#slideshow-player')).not.toBeVisible();
    await expect(page.getByRole('button', { name: 'Play slideshow', exact: true })).toBeFocused();
    await page.clock.fastForward(15000);
    await expect(page.locator('#slide-image')).not.toHaveAttribute('src');
    await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
    await expect(page.locator('#slide-status')).toHaveText('1 of 2');
    await page.getByRole('button', { name: 'Enter fullscreen', exact: true }).click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe('slideshow-screen');
    await page.keyboard.press('Space');
    await expect(page.locator('#slide-pause')).toHaveText('Resume slideshow');
    await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).click();
    await page.getByRole('button', { name: 'Close slideshow' }).click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
    await expect(page.getByRole('button', { name: 'Play slideshow', exact: true })).toBeFocused();
    await page.getByRole('button', { name: /Photo Album/ }).click();
    await choice.uncheck();
    await expect(choice).toBeEnabled();
    await page.getByRole('button', { name: 'Switch profile' }).click();
    await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
    await expect(page.locator('#slide-status')).toContainText('No photos selected');
  } finally {
    for (const id of ids) await request.delete(`/api/albums/${id}`, { headers: requestHeaders });
  }
});

test('slideshow handles load failures, close during loading, and unavailable photos', async ({ page }) => {
  await page.goto('/desktop');
  await page.route('**/api/slideshow', route => route.fulfill({ status: 500, body: '' }));
  await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
  await expect(page.locator('#slide-status')).toContainText('Unable to load slideshow');
  await page.getByRole('button', { name: 'Close slideshow' }).click();
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  await page.route('**/api/slideshow', async route => {
    await blocked;
    await route.fulfill({ json: [{ id: 999999, name: 'Missing photo', description: '' }] });
  });
  await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
  await expect(page.locator('#slide-status')).toHaveText('Loading slideshow…');
  await page.getByRole('button', { name: 'Close slideshow' }).click();
  release();
  await expect(page.locator('#slideshow-player')).not.toBeVisible();
  await expect(page.locator('#slide-image')).not.toHaveAttribute('src');
  await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
  await expect(page.locator('#slide-status')).toContainText('This photo is unavailable');
  await page.getByRole('button', { name: 'Next slide', exact: true }).click();
  await expect(page.locator('#slide-caption')).toHaveText('Missing photo');
});

test('slideshow timing and effects persist and respect reduced motion', async ({ page }) => {
  await page.route('**/api/slideshow', route => route.fulfill({ json: [
    { id: 900001, name: 'First', description: '' }, { id: 900002, name: 'Second', description: '' },
  ] }));
  await page.route('**/api/photos/90000*/preview', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="blue"/></svg>',
  }));
  await page.goto('/desktop');
  await page.clock.install();
  await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
  await expect(page.locator('#slide-status')).toHaveText('1 of 2');
  await expect(page.getByLabel('Transition duration')).toBeDisabled();
  await page.getByLabel('Time per photo').selectOption('10');
  await page.clock.fastForward(5000);
  await expect(page.locator('#slide-status')).toHaveText('1 of 2');
  await page.clock.fastForward(5000);
  await expect(page.locator('#slide-status')).toHaveText('2 of 2');
  await page.getByRole('button', { name: 'Pause slideshow', exact: true }).click();
  for (const effect of ['fade', 'slide', 'zoom']) {
    await page.getByLabel('Transition effect').selectOption(effect);
    await page.getByLabel('Transition duration').selectOption('2000');
    await page.getByRole('button', { name: 'Next slide', exact: true }).click();
    await expect.poll(() => page.locator('#slide-image').evaluate(img => img.getAnimations().length)).toBe(1);
    const animation = await page.locator('#slide-image').evaluate(img => {
      const animation = img.getAnimations()[0]; animation.pause(); animation.currentTime = 1000;
      return { duration: animation.effect.getTiming().duration, frames: animation.effect.getKeyframes(), opacity: getComputedStyle(img).opacity };
    });
    expect(animation.duration).toBe(2000);
    expect(Number(animation.opacity)).toBeGreaterThan(0);
    expect(Number(animation.opacity)).toBeLessThan(1);
    if (effect === 'slide') expect(animation.frames[0].transform).toContain('translateX');
    if (effect === 'zoom') expect(animation.frames[0].transform).toContain('scale');
  }
  await page.reload();
  await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
  await expect(page.getByLabel('Time per photo')).toHaveValue('10');
  await expect(page.getByLabel('Transition effect')).toHaveValue('zoom');
  await expect(page.getByLabel('Transition duration')).toHaveValue('2000');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('#slide-status')).toHaveText('1 of 2');
  await page.getByRole('button', { name: 'Next slide', exact: true }).click();
  await expect(page.locator('#slide-status')).toHaveText('2 of 2');
  await expect.poll(() => page.locator('#slide-image').evaluate(img => img.complete)).toBe(true);
  expect(await page.locator('#slide-image').evaluate(img => img.getAnimations().length)).toBe(0);
  await page.getByRole('button', { name: 'Enter fullscreen', exact: true }).click();
  await expect(page.locator('.slideshow-settings')).not.toBeVisible();
  await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).click();
  await expect(page.getByLabel('Transition effect')).toBeVisible();
  await page.getByLabel('Transition effect').selectOption('none');
  await expect(page.getByLabel('Transition duration')).toBeDisabled();
});

test('slideshow scroll stays inside the dialog on a short TV viewport', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 480 });
  await page.route('**/api/slideshow', route => route.fulfill({ json: [
    { id: 900010, name: 'TV photo', description: 'A caption for the short viewport.' },
  ] }));
  await page.route('**/api/photos/900010/preview', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="blue"/></svg>',
  }));
  await page.goto('/desktop');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const pageScrollBefore = await page.evaluate(() => scrollY);
  await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();

  const dialog = page.locator('#slideshow-player');
  await expect(dialog).toBeVisible();
  await expect(page.locator('body')).toHaveClass(/slideshow-open/);
  await expect(page.getByRole('button', { name: 'Enter fullscreen', exact: true })).toBeVisible();
  await expect.poll(() => dialog.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);

  await dialog.hover();
  await page.mouse.wheel(0, 1200);
  await expect.poll(() => dialog.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => scrollY)).toBe(pageScrollBefore);
  await expect(page.getByRole('button', { name: 'Enter fullscreen', exact: true })).toBeVisible();
  const controls = await page.locator('.slideshow-controls').boundingBox();
  expect(controls).not.toBeNull();
  expect(controls.y + controls.height).toBeLessThanOrEqual(480);

  await page.getByRole('button', { name: 'Close slideshow' }).click();
  await expect(page.locator('body')).not.toHaveClass(/slideshow-open/);
});

test('shuffle, fullscreen captions, and shared presets work through browser controls', async ({ page, request, browser }) => {
  let albumId, presetId;
  const spotify = 'https://open.spotify.com/playlist/0123456789012345678901';
  try {
    albumId = (await (await request.post('/api/albums', { headers: requestHeaders, data: { name: 'Preset album' } })).json()).id;
    await page.goto('/desktop');
    await page.evaluate(async id => {
      const canvas = document.createElement('canvas'); canvas.width = 20; canvas.height = 10;
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      for (let n = 1; n <= 4; n++) {
        const response = await fetch(`/api/albums/${id}/photos?name=Memory-${n}`, { method: 'POST', headers: { 'X-Requested-With': 'custom-plex' }, body: blob });
        if (!response.ok) throw new Error('Upload failed');
      }
    }, albumId);
    await page.clock.install();
    await page.getByRole('button', { name: 'Play slideshow', exact: true }).click();
    await page.getByText('Albums, presets & music', { exact: true }).click();
    await page.getByRole('checkbox', { name: 'Preset album', exact: true }).check();
    await expect(page.locator('#slide-status')).toHaveText('1 of 4');
    await page.getByRole('button', { name: 'Pause slideshow', exact: true }).click();
    await page.getByLabel('Photo order').selectOption('on');
    const seen = [];
    for (let n = 0; n < 4; n++) {
      seen.push(await page.locator('#slide-image').getAttribute('src'));
      await page.getByRole('button', { name: 'Next slide', exact: true }).click();
    }
    expect(new Set(seen).size).toBe(4);
    expect(await page.locator('#slide-image').getAttribute('src')).not.toBe(seen[3]);
    await page.getByRole('combobox', { name: 'Captions', exact: true }).selectOption('brief');
    await page.getByRole('button', { name: 'Enter fullscreen', exact: true }).click();
    await expect(page.locator('#slide-caption')).toBeVisible();
    await page.clock.fastForward(3000);
    await expect(page.locator('#slide-caption')).not.toBeVisible();
    await expect(page.locator('#slide-exit-fullscreen')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#slide-status')).toHaveText('2 of 4');
    await expect(page.locator('#slide-caption')).toBeVisible();
    await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).click();
    await page.getByRole('combobox', { name: 'Captions', exact: true }).selectOption('always');
    await page.getByLabel('Time per photo').selectOption('15');
    await page.getByLabel('Spotify playlist, album, or track link').fill(spotify + '?si=tracking');
    await expect(page.getByRole('link', { name: 'Open in Spotify' })).toHaveAttribute('href', spotify);
    await page.getByLabel('Preset name', { exact: true }).fill('Evening preset');
    await page.getByRole('button', { name: 'Save new preset', exact: true }).click();
    await expect(page.locator('#slide-setup-status')).toHaveText('Saved Evening preset.');
    presetId = Number(await page.locator('#slide-preset').inputValue());
    const second = await browser.newContext();
    try {
      const other = await second.newPage();
      await other.goto('http://127.0.0.1:18084/desktop');
      await other.getByRole('button', { name: 'Play slideshow', exact: true }).click();
      await other.getByText('Albums, presets & music', { exact: true }).click();
      await other.getByLabel('Saved presets').selectOption(String(presetId));
      await other.getByRole('button', { name: 'Load preset', exact: true }).click();
      await expect(other.locator('#slide-status')).toHaveText('1 of 4');
      await expect(other.getByLabel('Time per photo')).toHaveValue('15');
      await expect(other.getByLabel('Photo order')).toHaveValue('on');
      await expect(other.getByRole('combobox', { name: 'Captions', exact: true })).toHaveValue('always');
      await expect(other.getByRole('link', { name: 'Open in Spotify' })).toHaveAttribute('href', spotify);
      await other.getByLabel('Preset name', { exact: true }).fill('Updated preset');
      await other.getByRole('button', { name: 'Update preset', exact: true }).click();
      await expect(other.locator('#slide-setup-status')).toHaveText('Saved Updated preset.');
      await other.getByLabel('Spotify playlist, album, or track link').fill('javascript:alert(1)');
      await expect(other.getByRole('link', { name: 'Open in Spotify' })).not.toBeVisible();
      await other.getByRole('button', { name: 'Update preset', exact: true }).click();
      await expect(other.locator('#slide-setup-status')).toContainText('Use a Spotify');
      await other.getByRole('button', { name: 'Delete preset', exact: true }).click();
      await expect(other.locator('#slide-setup-status')).toContainText('Preset deleted');
    } finally { await second.close(); }
    const selected = await (await request.get('/api/slideshow/albums')).json();
    expect(selected).not.toContain(albumId);
  } finally {
    if (presetId) await request.delete(`/api/slideshow/presets/${presetId}`, { headers: requestHeaders });
    if (albumId) await request.delete(`/api/albums/${albumId}`, { headers: requestHeaders });
  }
});

test('remembered Parents login survives a profile switch without giving Baby private folder contents', async ({ page }) => {
  await page.goto('/desktop');
  await page.getByRole('button', { name: /Parents/ }).click();
  await page.getByLabel('Parents password').fill('browser-test-password');
  const remember = page.getByRole('checkbox', { name: /Remember Parents login/ });
  await expect(remember).not.toBeChecked();
  await remember.check();
  await page.getByRole('button', { name: 'Unlock collection' }).click();

  const folderName = 'Remembered login test folder';
  const approved = 'Browser-Test';
  const privateTitle = 'Browser-DVD';
  const approvedCard = page.locator('article.movie').filter({ hasText: approved });
  await approvedCard.getByRole('button', { name: 'Add to Baby profile' }).click();
  await expect(approvedCard.getByRole('button', { name: 'Remove from Baby profile' })).toBeVisible();
  const catalog = await (await page.request.get('/api/movies')).json();
  const privateMovie = catalog.find(movie => movie.title === privateTitle);

  for (const title of [approved, privateTitle]) {
    await page.getByRole('button', { name: `Move ${title} to folder` }).click();
    await page.getByLabel('Folder name', { exact: true }).fill(folderName);
    await page.getByRole('button', { name: 'Save folder' }).click();
  }
  await expect(page.getByRole('button', { name: `${folderName} 2 titles` })).toBeVisible();
  await page.getByRole('button', { name: 'Switch profile' }).click();
  const baby = page.getByRole('button', { name: /Baby/ });
  await expect(baby).toBeVisible();
  await page.reload();
  await baby.click();
  await page.getByRole('button', { name: `${folderName} 1 title` }).click();
  await expect(page.getByRole('button', { name: `Play ${approved}` })).toBeVisible();
  await expect(page.getByRole('button', { name: `Play ${privateTitle}` })).toHaveCount(0);
  expect((await page.request.get(`/media/${privateMovie.id}`)).status()).toBe(404);

  await page.getByRole('button', { name: 'Switch profile' }).click();
  await page.getByRole('button', { name: /Parents/ }).click();
  await expect(page.getByRole('button', { name: `${folderName} 2 titles` })).toBeVisible();
  for (const movie of catalog.filter(movie => [approved, privateTitle].includes(movie.title))) {
    const result = await page.request.post(`/api/movies/${movie.id}/folder`, {
      data: { name: '' }, headers: requestHeaders,
    });
    expect(result.status()).toBe(204);
  }
  const approvedMovie = catalog.find(movie => movie.title === approved);
  const revoke = await page.request.post(`/api/movies/${approvedMovie.id}/approval`, {
    data: { approved: false }, headers: requestHeaders,
  });
  expect(revoke.status()).toBe(204);

  await page.getByRole('button', { name: 'Sign out on this device' }).click();
  await page.getByRole('button', { name: /Parents/ }).click();
  await expect(page.getByLabel('Parents password')).toBeVisible();
  await expect(remember).not.toBeChecked();
});
