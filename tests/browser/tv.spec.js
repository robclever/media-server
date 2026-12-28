import { expect, test } from '@playwright/test';

const headers = { 'X-Requested-With': 'custom-plex' };
const password = 'browser-test-password';

test('TV default is remote-friendly, family-safe, and shares playback progress with the desktop', async ({ page, request }) => {
  // The webServer fixture generates only disposable synthetic videos and a disposable database.
  expect((await request.post('/api/login', {headers, data:{password}})).status()).toBe(204);
  const originals = await (await request.get('/api/movies')).json();
  const movie = originals.find(m => m.title === 'Browser-Test');
  const other = originals.find(m => m.title === 'Browser-DVD');
  expect(movie).toBeTruthy();
  expect(other).toBeTruthy();
  async function set(id, endpoint, data) {
    expect((await request.post('/api/movies/' + id + '/' + endpoint, {headers, data})).status()).toBe(204);
  }
  try {
    await set(movie.id,'approval',{approved:true});
    await set(movie.id,'folder',{name:'TV test folder'});
    await set(movie.id,'progress',{position:0,duration:40});
    await set(other.id,'approval',{approved:false});
    // Even a browser with a valid Parents session must start at the approved-only TV view.
    expect((await page.request.post('/api/login',{headers,data:{password}})).status()).toBe(204);
    await page.setViewportSize({width:1920,height:1080});
    await page.goto('/');
    await expect(page).toHaveTitle('Family Cinema TV');
    const palette = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return [style.getPropertyValue('--page').trim(),style.getPropertyValue('--accent').trim(),style.getPropertyValue('--focus').trim()];
    });
    expect(palette).toEqual(['#10171f','#5bb6ad','#8ed8d1']);
    await expect(page.getByRole('heading',{name:'Family library'})).toBeVisible();
    await expect(page.getByRole('button',{name:'TV test folder, 1 title'})).toBeVisible();
    await expect(page.locator('#movies')).not.toContainText('Browser-DVD');
    await expect(page.getByRole('link',{name:'Desktop & photos'})).toHaveAttribute('href','/desktop');
    await expect(page.locator('#header-actions #slideshow-view')).toBeVisible();
    await expect(page.locator('#header-actions #slideshow-view')).toHaveAttribute('href','/slideshow');
    await page.getByRole('button',{name:'TV test folder, 1 title'}).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading',{name:'TV test folder'})).toBeVisible();
    await expect(page.getByRole('button',{name:'Browser-Test, play'})).toBeFocused();
    await page.keyboard.press('Enter');
    const video=page.locator('#video');
    await expect.poll(()=>video.evaluate(v=>v.readyState)).toBeGreaterThanOrEqual(1);
    await expect.poll(()=>video.evaluate(v=>v.paused)).toBe(false);
    const saved=page.waitForResponse(r=>r.url().endsWith('/progress') && r.request().method()==='POST' && r.status()===204);
    await video.evaluate(v=>{v.currentTime=12;v.pause();});
    await saved;
    await page.keyboard.press('Escape');
    await expect(page.getByRole('heading',{name:'TV test folder'})).toBeVisible();
    await page.getByRole('button',{name:/Browser-Test, resume/}).click();
    await expect.poll(()=>video.evaluate(v=>v.currentTime)).toBeGreaterThan(11);
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'Back to all titles'}).click();
    await expect(page.getByRole('button',{name:'TV test folder, 1 title'})).toBeVisible();
    await page.getByRole('button',{name:'Parents',exact:true}).click();
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button',{name:'Sign in'}).click();
    await expect(page.getByRole('heading',{name:'Full library'})).toBeVisible();
    await page.getByRole('searchbox',{name:'Search movies'}).fill('DVD');
    await expect(page.locator('#movies .tile')).toHaveCount(1);
    await expect(page.locator('#movies')).toContainText('Browser-DVD');
    await page.getByRole('searchbox',{name:'Search movies'}).fill('');
    await page.getByRole('button',{name:'Switch to Family'}).click();
    await expect(page.getByRole('heading',{name:'Family library'})).toBeVisible();
    await expect(page.locator('#movies')).not.toContainText('Browser-DVD');
    await page.getByRole('button',{name:'Parents',exact:true}).click();
    await expect(page.getByLabel('Password')).toBeVisible();
    await expect(page.getByLabel('Remember Parents login on this device for 30 days')).not.toBeChecked();
    await page.getByRole('button',{name:'Cancel'}).click();
    await page.getByRole('link',{name:'Desktop & photos'}).click();
    await expect(page).toHaveURL(/\/desktop$/);
    await expect(page.getByRole('button',{name:/Photo Album/})).toBeVisible();
    await page.getByRole('link',{name:'TV view'}).click();
    await expect(page).toHaveTitle('Family Cinema TV');
    await expect(page.getByRole('button',{name:'TV test folder, 1 title'})).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(1920);
    await page.setViewportSize({width:1280,height:720});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(1280);
    await page.setViewportSize({width:390,height:844});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  } finally {
    for (const m of [movie,other]) {
      await set(m.id,'approval',{approved:m.approved});
      await set(m.id,'folder',{name:m.folder || ''});
      await set(m.id,'progress',{position:m.position || 0,duration:m.duration || 40});
    }
  }
});

test('one horizontal shelf fits reduced projector height and follows the remote', async ({ page }) => {
  const synthetic = Array.from({length:14},(_,i)=>({
    id:i+1,title:'Film '+String(i+1).padStart(2,'0'),approved:true,position:i===1 ? 12 : null,duration:60
  }));
  await page.route('**/api/movies',route=>route.fulfill({json:synthetic}));
  await page.setViewportSize({width:1280,height:720});
  await page.goto('/');
  const cards=page.locator('#movies .tile');
  await expect(cards).toHaveCount(14);
  await cards.first().focus();
  const initialY=await cards.first().evaluate(e=>e.getBoundingClientRect().top);
  for(let i=0;i<10;i++) await page.keyboard.press('ArrowRight');
  await expect(cards.nth(10)).toBeFocused();
  expect(await page.locator('#movies').evaluate(e=>e.scrollLeft)).toBeGreaterThan(0);
  expect(await cards.nth(10).evaluate(e=>e.getBoundingClientRect().top)).toBeCloseTo(initialY,0);
  for(const size of [{width:960,height:420},{width:640,height:360}]){
    await page.setViewportSize(size);
    await expect.poll(()=>page.evaluate(()=>parseInt(getComputedStyle(document.documentElement).getPropertyValue('--tv-height')))).toBe(size.height);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollHeight)).toBeLessThanOrEqual(size.height);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
    const info=await cards.nth(10).locator('.tile-info').boundingBox();
    expect(info.y+info.height).toBeLessThanOrEqual(size.height);
  }
  await page.setViewportSize({width:1280,height:720});
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Emulation.setPageScaleFactor',{pageScaleFactor:1.4});
  await expect.poll(()=>page.evaluate(()=>Math.abs(parseInt(getComputedStyle(document.documentElement).getPropertyValue('--tv-height'))-Math.floor(visualViewport.height)))).toBeLessThanOrEqual(1);
  const zoomFit=await page.evaluate(()=>{
    const card=document.activeElement.closest('.tile') || document.querySelector('#movies .tile');
    const info=card.querySelector('.tile-info').getBoundingClientRect();
    return {bottom:info.bottom,viewport:visualViewport.height};
  });
  expect(zoomFit.bottom).toBeLessThanOrEqual(zoomFit.viewport+1);
  await cdp.send('Emulation.setPageScaleFactor',{pageScaleFactor:1});
  await cdp.detach();
  await page.getByRole('button',{name:'Continue watching'}).click();
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('Resume');
  await page.getByRole('button',{name:'All titles',exact:true}).click();
  await expect(cards).toHaveCount(14);
});

test('portrait phone has complete two-column cards and a compact collapsible menu', async ({ browser }) => {
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2});
  const page = await context.newPage();
  try {
    const films=Array.from({length:12},(_,i)=>({
      id:i+1,title:'Family Film '+String(i+1).padStart(2,'0'),approved:true,
      position:i===1 ? 12 : null,duration:60
    }));
    await page.route('**/api/movies',route=>route.fulfill({json:films}));
    await page.route('**/api/movies/*/cover',route=>{
      const id=Number(route.request().url().match(/movies\/(\d+)\/cover/)[1]);
      const colors=['#305d67','#343e65','#653e50','#49735c'];
      const svg='<svg xmlns="http://www.w3.org/2000/svg" width="180" height="270" viewBox="0 0 180 270"><rect width="180" height="270" fill="'+colors[id%4]+'"/><circle cx="90" cy="111" r="48" fill="#d3e2e2" opacity=".22"/><path d="M35 190 L85 125 140 190 Z" fill="#e2e9ed" opacity=".45"/><text x="90" y="235" font-family="Arial" text-anchor="middle" fill="#e2e9ed" font-size="14">TEST FILM '+id+'</text></svg>';
      return route.fulfill({contentType:'image/svg+xml',body:svg});
    });
    await page.goto('http://127.0.0.1:18084/');
    const cards=page.locator('#movies .tile');
    await expect(cards).toHaveCount(12);
    await expect.poll(()=>page.evaluate(()=>document.documentElement.classList.contains('mobile-view'))).toBe(true);
    await expect(page.getByRole('button',{name:'Menu'})).toBeVisible();
    await expect(page.getByRole('button',{name:'Parents',exact:true})).toBeHidden();
    await expect(page.getByRole('link',{name:'Desktop & photos'})).toBeHidden();
    await expect(page.getByRole('link',{name:'Slideshow',exact:true})).toBeHidden();
    const [first,second,third]=await Promise.all([cards.nth(0).boundingBox(),cards.nth(1).boundingBox(),cards.nth(2).boundingBox()]);
    expect(first.y).toBeCloseTo(second.y,0);
    expect(second.x).toBeGreaterThan(first.x+first.width);
    expect(third.y).toBeGreaterThan(first.y+first.height);
    expect(first.y+first.height).toBeLessThanOrEqual(844);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
    expect(await page.evaluate(()=>document.documentElement.scrollHeight)).toBeGreaterThan(844);
    expect(await page.locator('#movies').evaluate(e=>getComputedStyle(e).overflowX)).toBe('visible');
    expect(await page.getByRole('searchbox').evaluate(e=>parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThanOrEqual(16);
    if(process.env.MOBILE_QA_SCREENSHOT) await page.screenshot({path:process.env.MOBILE_QA_SCREENSHOT});
    await page.getByRole('button',{name:'Menu'}).tap();
    await expect(page.getByRole('button',{name:'Parents',exact:true})).toBeVisible();
    await expect(page.getByRole('link',{name:'Desktop & photos'})).toBeVisible();
    await expect(page.getByRole('link',{name:'Slideshow',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Menu'}).tap();
    await expect(page.getByRole('link',{name:'Desktop & photos'})).toBeHidden();
    await page.getByRole('searchbox').fill('Film 08');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('Family Film 08');
    await page.getByRole('searchbox').fill('');
    await expect(cards).toHaveCount(12);
    await page.getByRole('button',{name:'Continue watching'}).tap();
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('Resume');
    await page.getByRole('button',{name:'All titles',exact:true}).tap();
    await expect(cards).toHaveCount(12);
    await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
    await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeGreaterThan(0);
    await expect(cards.last()).toBeInViewport();
  } finally {
    await context.close();
  }
});


test('TV remembers Parents opt-in, protects Family after reload, and forgets the device', async ({ page, request }) => {
  expect((await request.post('/api/login',{headers,data:{password}})).status()).toBe(204);
  const movies=await (await request.get('/api/movies')).json();
  const approved=movies.find(m=>m.title==='Browser-Test');
  const privateMovie=movies.find(m=>m.title==='Browser-DVD');
  expect(approved).toBeTruthy(); expect(privateMovie).toBeTruthy();
  async function approval(movie, value) {
    expect((await request.post('/api/movies/'+movie.id+'/approval',{headers,data:{approved:value}})).status()).toBe(204);
  }
  try {
    await approval(approved,true); await approval(privateMovie,false);
    await page.setViewportSize({width:960,height:420});
    await page.goto('/');
    await expect(page.locator('#status')).toContainText('Family profile');
    await expect(page.locator('#movies')).not.toContainText(privateMovie.title);
    await page.getByRole('button',{name:'Parents',exact:true}).click();
    const remember=page.getByLabel('Remember Parents login on this device for 30 days');
    await expect(remember).not.toBeChecked();
    await page.getByLabel('Password').fill(password);
    await remember.focus(); await page.keyboard.press('Enter'); await expect(remember).toBeChecked();
    await page.getByRole('button',{name:'Sign in'}).click();
    await expect(page.locator('#status')).toContainText('Parents profile');
    await expect(page.locator('#movies')).toContainText(privateMovie.title);
    const cookies=await page.context().cookies();
    const saved=cookies.find(c=>c.name==='remember_parents');
    expect(saved).toBeTruthy(); expect(saved.httpOnly).toBe(true);
    expect(saved.sameSite).toBe('Strict'); expect(saved.path).toBe('/api/session');
    expect(saved.expires-Date.now()/1000).toBeGreaterThan(29*86400);
    expect(saved.value).not.toBe(password);
    expect(await page.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}))).not.toContain(password);
    await page.getByRole('button',{name:'Switch to Family'}).click();
    await expect(page.locator('#status')).toContainText('Family profile');
    await expect(page.locator('#movies')).not.toContainText(privateMovie.title);
    expect((await page.request.get('/media/'+privateMovie.id)).status()).toBe(404);
    await page.getByRole('button',{name:'Parents',exact:true}).click();
    await expect(page.locator('#status')).toContainText('Parents profile');
    await expect(page.locator('#movies')).toContainText(privateMovie.title);
    await page.reload();
    await expect(page.locator('#status')).toContainText('Family profile');
    await expect(page.locator('#movies')).not.toContainText(privateMovie.title);
    expect((await page.request.get('/media/'+privateMovie.id)).status()).toBe(404);
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('button',{name:'Menu'}).click();
    await page.getByRole('button',{name:'Parents',exact:true}).click();
    await expect(page.locator('#status')).toContainText('Parents profile');
    await expect(page.locator('#movies')).toContainText(privateMovie.title);
    await page.getByRole('button',{name:'Menu'}).click();
    await page.getByRole('button',{name:'Forget login'}).click();
    await expect(page.locator('#status')).toContainText('Family profile');
    await expect(page.locator('#movies')).not.toContainText(privateMovie.title);
    expect((await page.context().cookies()).find(c=>c.name==='remember_parents')).toBeUndefined();
    expect((await page.request.get('/media/'+privateMovie.id)).status()).toBe(404);
    await page.getByRole('button',{name:'Menu'}).click();
    await page.getByRole('button',{name:'Parents',exact:true}).click();
    await expect(page.getByLabel('Password')).toBeVisible();
    await expect(remember).not.toBeChecked();
  } finally {
    await approval(approved,approved.approved); await approval(privateMovie,privateMovie.approved);
  }
});
