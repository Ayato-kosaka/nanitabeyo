-- #2194 postgis を読み込めない Postgres のための代用品（db.sh が、本物を試してだめなときだけ使う）。
--
-- 【設計】既存の表が使うのは restaurants.location（経度・緯度の点）と、その距離の計算だけなので、
-- 組み込みの point と球面の式で置く。距離は地球を球とみなすため本物と最大 0.5% ほどずれる。
-- 空間索引を使う検索の速さ・実行計画は確かめられない。それを見るときは本物の postgis で動かすこと。
CREATE DOMAIN extensions.geography AS point;
CREATE FUNCTION extensions.st_makepoint(double precision, double precision) RETURNS point
  LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT point($1, $2) $$;
CREATE FUNCTION extensions.st_setsrid(point, integer) RETURNS point
  LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT $1 $$;
CREATE FUNCTION extensions.st_distance(extensions.geography, extensions.geography) RETURNS double precision
  LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT 2 * 6371008.8 * asin(least(1, sqrt(
      sin(radians(($2::point)[1] - ($1::point)[1]) / 2) ^ 2
      + cos(radians(($1::point)[1])) * cos(radians(($2::point)[1]))
        * sin(radians(($2::point)[0] - ($1::point)[0]) / 2) ^ 2)))
  $$;
CREATE FUNCTION extensions.st_dwithin(extensions.geography, extensions.geography, double precision) RETURNS boolean
  LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT extensions.st_distance($1, $2) <= $3 $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA extensions TO PUBLIC;
