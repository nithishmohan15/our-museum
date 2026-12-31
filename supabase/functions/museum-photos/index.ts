/// <reference lib="deno.ns" />

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const bucket = 'museum-photos';
const roomId = 'our-museum';
const photoIdPattern = /^photo-[A-Za-z0-9-]{8,100}$/;

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function adminHeaders(serviceKey: string) {
  return { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
}

function objectPath(id: string) {
  if (!photoIdPattern.test(id)) throw new Error('Invalid photo id.');
  return `${roomId}/${id}.jpg`;
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return respond({ error: 'Method not allowed.' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const roomCode = Deno.env.get('MUSEUM_ROOM_CODE');
  if (!supabaseUrl || !serviceKey || !roomCode) {
    return respond({ error: 'Cloud storage is not configured on the server.' }, 503);
  }

  let input: Record<string, unknown>;
  try {
    input = await request.json();
  } catch {
    return respond({ error: 'Invalid JSON request.' }, 400);
  }
  if (input.roomCode !== roomCode) return respond({ error: 'Incorrect museum code.' }, 401);

  const baseUrl = supabaseUrl.replace(/\/$/, '');
  const headers = adminHeaders(serviceKey);

  try {
    if (input.action === 'load') {
      const stateResponse = await fetch(
        `${baseUrl}/rest/v1/museum_cloud_state?room_id=eq.${encodeURIComponent(roomId)}&select=state&limit=1`,
        { headers },
      );
      if (!stateResponse.ok) throw new Error(`Could not load gallery state (${stateResponse.status}).`);
      const rows = await stateResponse.json();
      if (!Array.isArray(rows) || !rows.length) return respond({ state: null, photos: [] });

      const state = rows[0].state;
      const photos = await Promise.all((Array.isArray(state.photos) ? state.photos : []).map(async (photo: Record<string, unknown>) => {
        const path = objectPath(String(photo.id || ''));
        const signResponse = await fetch(
          `${baseUrl}/storage/v1/object/sign/${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`,
          {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ expiresIn: 3600 }),
          },
        );
        if (!signResponse.ok) throw new Error(`Could not create a photo download link (${signResponse.status}).`);
        const signed = await signResponse.json();
        const signedPath = String(signed.signedURL || '');
        if (!signedPath) throw new Error('Supabase returned an empty photo download link.');
        return {
          ...photo,
          signedUrl: signedPath.startsWith('http') ? signedPath : `${baseUrl}/storage/v1${signedPath}`,
        };
      }));
      return respond({ state, photos });
    }

    if (input.action === 'save_state') {
      if (!input.state || typeof input.state !== 'object') return respond({ error: 'Gallery state is required.' }, 400);
      const state = input.state as Record<string, unknown>;
      const photos = Array.isArray(state.photos) ? state.photos.map((photo: Record<string, unknown>) => ({
        id: String(photo.id || ''),
        name: String(photo.name || 'Photo'),
        width: Number(photo.width) || 0,
        height: Number(photo.height) || 0,
        frameId: typeof photo.frameId === 'string' ? photo.frameId : null,
      })) : [];
      for (const photo of photos) objectPath(photo.id);
      const storedState = { ...state, photos };
      const saveResponse = await fetch(`${baseUrl}/rest/v1/museum_cloud_state?on_conflict=room_id`, {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify({ room_id: roomId, state: storedState, updated_at: new Date().toISOString() }),
      });
      if (!saveResponse.ok) throw new Error(`Could not save gallery state (${saveResponse.status}).`);
      return respond({ ok: true });
    }

    if (input.action === 'put_photo') {
      const photo = input.photo as Record<string, unknown> | undefined;
      if (!photo || typeof photo.id !== 'string' || typeof photo.data !== 'string') {
        return respond({ error: 'Photo data is required.' }, 400);
      }
      const path = objectPath(photo.id);
      const dataMatch = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(photo.data);
      if (!dataMatch) return respond({ error: 'Expected a JPEG photo.' }, 400);
      const binary = atob(dataMatch[1]);
      if (binary.length > 10 * 1024 * 1024) return respond({ error: 'Photo exceeds the 10 MB limit.' }, 413);
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      const uploadResponse = await fetch(
        `${baseUrl}/storage/v1/object/${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`,
        {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'image/jpeg', 'x-upsert': 'true' },
          body: bytes,
        },
      );
      if (!uploadResponse.ok) throw new Error(`Could not upload photo (${uploadResponse.status}).`);
      return respond({ ok: true });
    }

    if (input.action === 'delete_photo') {
      const path = objectPath(String(input.photoId || ''));
      const deleteResponse = await fetch(`${baseUrl}/storage/v1/object/${bucket}`, {
        method: 'DELETE',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefixes: [path] }),
      });
      if (!deleteResponse.ok) throw new Error(`Could not delete photo (${deleteResponse.status}).`);
      return respond({ ok: true });
    }

    return respond({ error: 'Unknown cloud action.' }, 400);
  } catch (error) {
    console.error(error);
    return respond({ error: error instanceof Error ? error.message : 'Cloud storage request failed.' }, 500);
  }
});
