import { expect, test } from '@playwright/test';

const films = [
 {id:101,title:'A Both scores',approved:true,imdb_rating:8.2,metascore:83,position:12,duration:40},
 {id:102,title:'B Audience only',approved:true,imdb_rating:7.5,metascore:null},
 {id:103,title:'C Critics only',approved:true,imdb_rating:null,metascore:0},
 {id:104,title:'D Missing scores',approved:true,imdb_rating:null,metascore:null},
 {id:105,title:'E Invalid scores',approved:true,imdb_rating:99,metascore:-2}
];

test('cached IMDb and critic ribbons match the concept on TV, phone, and desktop',async({page})=>{
 await page.route('**/api/movies',r=>r.fulfill({json:films}));
 await page.route('**/api/movies/*/cover*',r=>r.fulfill({status:404}));
 await page.setViewportSize({width:1280,height:720});
 await page.goto('/');
 await expect(page.locator('#movies .tile')).toHaveCount(5);
 const both=page.locator('[data-movie-id="101"] .movie-score-banner');
 await expect(both).toContainText('IMDb audience8.2/10');
 await expect(both).toContainText('Metascore83/100');
 await expect(both).toHaveClass(/has-progress/);
 await expect(page.locator('[data-movie-id="102"] .movie-score-banner')).toContainText('Metascore—');
 await expect(page.locator('[data-movie-id="103"] .movie-score-banner')).toContainText('Metascore0/100');
 await expect(page.locator('[data-movie-id="104"] .movie-score-banner')).toHaveCount(0);
 await expect(page.locator('[data-movie-id="105"] .movie-score-banner')).toHaveCount(0);
 expect(await both.evaluate(e=>{const a=e.getBoundingClientRect(),b=e.parentElement.getBoundingClientRect();return a.left>=b.left-1&&a.right<=b.right+1&&a.bottom<=b.bottom})).toBe(true);
 await page.setViewportSize({width:390,height:844});
 await expect.poll(()=>page.evaluate(()=>document.documentElement.classList.contains('mobile-view'))).toBe(true);
 await expect(both).toBeVisible();
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
 await page.goto('/desktop');
 await page.getByRole('button',{name:/Baby/}).click();
 await expect(page.locator('.movie .movie-score-banner')).toHaveCount(3);
 await expect(page.locator('.movie').filter({hasText:'A Both scores'}).locator('.movie-score-banner')).toContainText('8.2/10');
 await expect(page.locator('.movie').filter({hasText:'D Missing scores'}).locator('.movie-score-banner')).toHaveCount(0);
});
