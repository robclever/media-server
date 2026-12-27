'use strict';
const $ = id => document.getElementById(id);
/** Sends a same-origin API request and converts known status codes to useful UI errors. */
async function api(path, data, method) {
  const response = await fetch(path, {method: method || (data === undefined ? 'GET' : 'POST'), headers: {'Content-Type': 'application/json', 'X-Requested-With': 'custom-plex'}, body: data === undefined ? undefined : JSON.stringify(data)});
  if (!response.ok) {
    if (response.status === 401) throw new Error('Please sign in with the parents password.');
    if (response.status === 429) throw new Error('Too many attempts. Please wait a minute.');
    if (response.status === 503) throw new Error('Set the parents password using the local set-password command first.');
    throw new Error(`Request failed (${response.status}). Please try again.`);
  }
  return response.status === 204 ? null : response.json();
}
