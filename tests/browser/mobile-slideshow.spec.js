import { expect, test } from '@playwright/test';

test('phone opens slideshow from the menu, shows playback controls and supports settings without desktop', async ({ browser }) => {
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2});
  try {
    const page = await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    // Simulate the iOS browser case without native element fullscreen.
    await page.addInitScript(() => Object.defineProperty(document,'fullscreenEnabled',{value:false}));
    const memory = [{id:90001,name:'Sample lake',description:'A sunny afternoon'},{id:90002,name:'Sample hills',description:'A weekend walk'}];
    await page.route('**/api/slideshow',route=>route.fulfill({json:memory}));
    await page.route('**/api/slideshow?albums=*',route=>route.fulfill({json:memory}));
    await page.route('**/api/albums',route=>route.fulfill({json:[{id:1,name:'Test album'}]}));
    await page.route('**/api/slideshow/albums',route=>route.fulfill({json:[1]}));
    await page.route('**/api/slideshow/presets',route=>route.fulfill({json:[]}));
    await page.route('**/api/photos/*/preview',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="600" height="450"><rect width="600" height="450" fill="#315764"/><circle cx="420" cy="110" r="60" fill="#a5c6d8"/><path d="M0 430 L200 120 370 430Z" fill="#547c7c"/></svg>'}));
    await page.goto('http://127.0.0.1:18084/');
    const link=page.getByRole('link',{name:'Slideshow',exact:true});
    await expect(link).toBeHidden();
    await page.getByRole('button',{name:'Menu'}).tap();
    await expect(link).toBeVisible();
    await expect(page.locator('#header-actions #slideshow-view')).toBeVisible();
    await link.tap();
    await expect(page).toHaveURL(/\/slideshow$/);
    await expect(page.getByRole('dialog',{name:'Family slideshow'})).toBeVisible();
    await expect(page.locator('#slide-status')).toHaveText('1 of 2');
    await expect.poll(()=>page.locator('#slide-image').evaluate(img=>img.complete && img.naturalWidth>0)).toBe(true);
    await expect(page.getByLabel('Time per photo')).toBeHidden();
    await expect(page.getByRole('button',{name:'Enter fullscreen'})).toBeHidden();
    const controls=page.locator('.slideshow-controls');
    const bounds=await controls.boundingBox();
    expect(bounds.y+bounds.height).toBeLessThanOrEqual(844);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
    if(process.env.SLIDESHOW_QA_SCREENSHOT) await page.screenshot({path:process.env.SLIDESHOW_QA_SCREENSHOT});
    await page.getByRole('button',{name:'Pause slideshow'}).tap();
    await page.getByRole('button',{name:'Next slide'}).tap();
    await expect(page.locator('#slide-status')).toHaveText('2 of 2');
    await page.getByRole('button',{name:'Previous slide'}).tap();
    await expect(page.locator('#slide-status')).toHaveText('1 of 2');
    await page.getByRole('button',{name:'Slideshow settings'}).tap();
    await expect(page.getByLabel('Time per photo')).toBeVisible();
    await page.getByLabel('Time per photo').selectOption('10');
    await page.getByText('Albums, presets & music',{exact:true}).tap();
    await expect(page.getByRole('checkbox',{name:'Test album'})).toBeChecked();
    await page.getByRole('button',{name:'Slideshow settings'}).tap();
    await expect(page.getByLabel('Time per photo')).toBeHidden();
    await page.getByRole('button',{name:'Close slideshow'}).tap();
    await expect(page).toHaveURL('http://127.0.0.1:18084/');
    await expect(link).toBeHidden();
    await page.getByRole('button',{name:'Menu'}).tap();
    await expect(link).toBeVisible();
    expect(errors).toEqual([]);
  } finally {await context.close();}
});

test('desktop launch reveals greeting and profile cards once, and respects reduced motion', async ({ page }) => {
  await page.goto('/desktop',{waitUntil:'domcontentloaded'});
  await expect(page.locator('.profile-intro')).toHaveCSS('animation-name','cinema-intro');
  await expect(page.locator('#baby')).toHaveCSS('animation-delay','0.58s');
  await expect(page.locator('#parents')).toHaveCSS('animation-delay','0.72s');
  await expect(page.locator('#photo-profile')).toHaveCSS('animation-delay','0.86s');
  await expect(page.locator('body')).not.toHaveClass(/desktop-launch/);
  await expect(page.locator('#photo-profile')).toHaveCSS('opacity','1');
  await page.getByRole('button',{name:/Baby/}).click();
  await page.getByRole('button',{name:'Switch profile'}).click();
  await expect(page.locator('.profile-intro')).toHaveCSS('animation-name','none');
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.reload({waitUntil:'domcontentloaded'});
  await expect(page.locator('.profile-intro')).toHaveCSS('animation-name','none');
  await expect(page.locator('#photo-profile')).toHaveCSS('opacity','1');
});
