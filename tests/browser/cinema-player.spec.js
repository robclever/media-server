import {expect,test} from '@playwright/test';
test.use({baseURL:'http://127.0.0.1:18085'});
const headers={'X-Requested-With':'custom-plex'};
const password='browser-test-password';

async function approveFixture(request,run) {
  expect((await request.post('/api/login',{headers,data:{password}})).status()).toBe(204);
  const original=(await (await request.get('/api/movies')).json()).find(m=>m.title==='Browser-Test');
  const set=async(endpoint,data)=>expect((await request.post('/api/movies/'+original.id+'/'+endpoint,{headers,data})).status()).toBe(204);
  try {
    await set('approval',{approved:true});await set('folder',{name:''});await set('progress',{position:0,duration:40});
    await run(original);
  } finally {
    await set('approval',{approved:original.approved});await set('folder',{name:original.folder||''});
    await set('progress',{position:original.position||0,duration:original.duration||40});
  }
}
test('integrated desktop player fills the app, hides controls, seeks, saves progress and restores focus',async({page,request})=>{
 await approveFixture(request,async movie=>{
  await page.setViewportSize({width:1280,height:720});
  await page.goto('/desktop');await page.getByRole('button',{name:/Baby/}).click();
  const play=page.getByRole('button',{name:'Play Browser-Test'});
  await play.click();
  const player=page.locator('#player'),video=page.locator('#video');
  await expect(player).toBeVisible();
  expect(await player.evaluate(e=>e.tagName)).toBe('SECTION');
  await expect(page.locator('#library')).toBeHidden();
  await expect(page.locator('body')).toHaveClass(/cinema-active/);
  await expect.poll(()=>video.evaluate(v=>v.paused)).toBe(false);
  await expect.poll(()=>player.evaluate(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})).toEqual([0,0,1280,720]);
  await expect.poll(()=>video.evaluate(v=>v.controls)).toBe(false);
  await expect(player).toHaveClass(/controls-hidden/,{timeout:7500});
  await page.keyboard.press('ArrowRight');
  await expect(player).not.toHaveClass(/controls-hidden/);
  await expect(page.getByRole('button',{name:'Pause',exact:true})).toBeFocused();
  await page.getByRole('button',{name:'Pause',exact:true}).click();
  await expect.poll(()=>video.evaluate(v=>v.paused)).toBe(true);
  await page.getByRole('button',{name:'Forward 10 seconds'}).click();
  await expect.poll(()=>video.evaluate(v=>v.currentTime)).toBeGreaterThan(10);
  await page.getByLabel('Playback position').fill('37.5');
  await expect.poll(()=>video.evaluate(v=>v.currentTime)).toBeCloseTo(15,0);
  await page.getByRole('button',{name:'Mute',exact:true}).click();
  await expect.poll(()=>video.evaluate(v=>v.muted)).toBe(true);
  await page.getByRole('button',{name:'Unmute',exact:true}).click();
  await expect.poll(()=>video.evaluate(v=>v.muted)).toBe(false);
  await expect(page.getByRole('button',{name:'Captions',exact:true})).toBeHidden();
  await video.evaluate(v=>v.addTextTrack('captions','English','en'));
  const captions=page.getByRole('button',{name:'Captions',exact:true});
  await expect(captions).toBeVisible();await captions.click();
  await expect(captions).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:'Playback settings'}).click();
  await expect(page.locator('#player-settings')).toBeVisible();
  await page.keyboard.press('Escape');await expect(page.locator('#player-settings')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(player).toBeHidden();await expect(page.locator('#library')).toBeVisible();
  await expect(play).toBeFocused();
  await expect.poll(async()=>{const m=(await (await request.get('/api/movies')).json()).find(m=>m.id===movie.id);return m.position}).toBeCloseTo(15,0);
  await play.click();await expect.poll(()=>video.evaluate(v=>v.currentTime)).toBeGreaterThanOrEqual(14);
  await page.keyboard.press('Escape');
 });
});
test('shared remote and phone-player controls fit short viewports and remain usable',async({page,request})=>{
 await approveFixture(request,async()=>{
  await page.setViewportSize({width:960,height:420});
  await page.goto('/');
  const play=page.getByRole('button',{name:'Browser-Test, play'});
  await play.click();
  const player=page.locator('#player'),video=page.locator('#video');
  await expect.poll(()=>video.evaluate(v=>v.paused)).toBe(false);
  await expect(player).toBeVisible();
  await expect(player).toHaveClass(/controls-hidden/,{timeout:7500});
  await page.keyboard.press('Enter');
  await expect(player).not.toHaveClass(/controls-hidden/);
  await expect(page.getByRole('button',{name:'Pause',exact:true})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(()=>video.evaluate(v=>v.paused)).toBe(true);
  for(const size of [{width:844,height:390},{width:390,height:844},{width:640,height:360}]){
    await page.setViewportSize(size);
    await expect.poll(()=>player.evaluate(e=>{const r=e.getBoundingClientRect();return [r.width,r.height]})).toEqual([size.width,size.height]);
    expect(await page.locator('.cinema-tools').evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);
    await expect(page.getByRole('button',{name:'Playback settings'})).toBeInViewport();
  }
  await page.getByRole('button',{name:'Playback settings'}).click();
  await expect(page.locator('#player-settings')).toBeVisible();
  await page.keyboard.press('Escape');await expect(page.locator('#player-settings')).toBeHidden();
  await page.keyboard.press('Escape');await expect(player).toBeHidden();
  await expect(page.locator('#home')).toBeVisible();
 });
});
