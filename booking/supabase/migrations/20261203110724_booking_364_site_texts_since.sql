-- ============================================================
-- booking_364_site_texts_since: sivuston ja kaupan tekstimuutokset näkyviin ilman uutta julkaisua (UX-vaihe 3, osa 1; Joonas 3.12.2026 klo 12.32).
--  * booking.public_site_texts_since(p_since, p_prefixes, p_lang): vain p_since:n JÄLKEEN julkaistut tekstit (pieni delta).
--    Build leimaa jokaiseen sivuun hetken, jolloin sen tekstit haettiin; selain hakee vain sen jälkeen muuttuneet rivit
--    ja päivittää ne sivulle (staattinen sivusto: public/js/live-texts.js, kauppa: booking/shop/src/live-texts.js).
--    Uusi julkaisu nollaa deltan, koska uusi build lukee kaikki jo julkaistut tekstit.
--  * Sama näkyvyys kuin public_get_site_texts: vain julkaistu teksti, ei locked-luokkaa (hinnat, linkit), ei piilotettuja aikajanasegmenttejä.
--    Hallinnan tekstit (ui.admin.*, admin.*) rajataan pois: ne eivät kuulu julkiselle sivustolle.
--  * Vain luku, ei kirjoituksia. Enintään 1000 riviä (truncated = true, jos rajalle osutaan; selain jättää silloin delta-päivityksen
--    väliin ja sivu näyttää buildin tekstit). p_since on pakollinen: koko taulukkoa ei voi hakea tällä funktiolla.
--  * Indeksi published_at-sarakkeelle (osittainen).
-- Rollback: rollbacks/20261203125000_booking_364_ROLLBACK.sql
-- ============================================================
set local lock_timeout = '5s';

create index if not exists site_texts_published_at_idx on booking.site_texts (published_at) where published_version > 0;

create or replace function booking.public_site_texts_since(p_since timestamptz, p_prefixes text[] default null, p_lang text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_rows jsonb; v_n int; v_pfx text[]; v_lang text := lower(btrim(coalesce(p_lang, '')));
begin
  if p_since is null then return jsonb_build_object('ok', false, 'code', 'since_required', 'message', 'p_since vaaditaan'); end if;
  if v_lang <> '' and v_lang not in ('fi', 'en') then return jsonb_build_object('ok', false, 'code', 'invalid_lang', 'message', 'Kieli: fi tai en'); end if;
  if p_prefixes is not null then
    if cardinality(p_prefixes) > 20 or exists (select 1 from unnest(p_prefixes) x where x is null or x !~ '^[a-z0-9_.]{1,60}$') then
      return jsonb_build_object('ok', false, 'code', 'invalid_prefix', 'message', 'Virheellinen avainetuliite');
    end if;
    select array_agg(x || '%') into v_pfx from unnest(p_prefixes) x;
  end if;
  select coalesce(jsonb_agg(j order by pa, k), '[]'::jsonb), count(*) into v_rows, v_n from (
    select t.published_at pa, t.key || '|' || t.lang k,
           jsonb_build_object('key', t.key, 'lang', t.lang, 'text', t.published_text, 'version', t.published_version, 'placeholders', to_jsonb(t.placeholders), 'published_at', t.published_at) j
      from booking.site_texts t
     where t.published_version > 0 and t.published_text <> '' and t.class <> 'locked' and t.published_at > p_since
       and t.key !~ '^(ui\.admin|admin)\.'
       and (v_lang = '' or t.lang = v_lang) and (v_pfx is null or t.key like any (v_pfx))
       and not (t.source_table = 'booking.product_timeline_segments' and exists (select 1 from booking.product_timeline_segments s where s.id::text = t.source_pk and not s.customer_visible))
     order by t.published_at, t.key, t.lang limit 1001) x;
  if v_n > 1000 then
    return jsonb_build_object('ok', true, 'generated_at', now(), 'truncated', true, 'texts', '[]'::jsonb);
  end if;
  return jsonb_build_object('ok', true, 'generated_at', now(), 'truncated', false, 'texts', v_rows);
end $$;

revoke all on function booking.public_site_texts_since(timestamptz, text[], text) from public, anon, authenticated;
grant execute on function booking.public_site_texts_since(timestamptz, text[], text) to anon, authenticated, service_role;
