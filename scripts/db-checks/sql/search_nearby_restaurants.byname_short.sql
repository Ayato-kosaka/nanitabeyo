WITH 
      nearby AS (
        /*
          #1629 【設計】**距離順の枝も «KNN と ST_DWithin を同じ WHERE に並べない»。
          ただし «店名あり» と «店名なし» で正しい形が違うので、ここで分ける。**

          この枝も、直前まで近傍枠（nearest）とまったく同じ形で同じ穴があった。
          再現環境の実測（custom plan）:

            半径 20km    … restaurants から延べ 272,592 行 / 197 ms
            半径 1,500km … 延べ 566,380 行 / 653 ms

          住所照合（orderByDistance）は半径 1km 固定なので実害は出ていなかったが、
          **店名検索はクライアントの viewport 半径をそのまま受け取る**（#1629 で
          50km clamp を外した）ので、日本全体を映して店名を打つと踏む経路である。

          ## 店名あり … 駆動表は «店名» でなければならない

          店名は trgm 索引（idx_restaurants_name_trgm）で十分に絞れる。
          そこで **KNN 演算子を使わず ST_Distance で並べる**。KNN が無ければ
          «GIST を舐めて並べ替える» 経路自体が存在しないので、プランナは
          trgm で絞ってから小さな集合を並べ替えるしかない。
          再現環境（半径 1,500km・希少な店名）で Bitmap Index Scan on
          idx_restaurants_name_trgm → 8 ms。

          ⚠️ #1951 **「trgm で絞れる」が成り立つのは «連続する語が 3 文字以上» のときだけ**である。
             2 文字以下の中間一致（パーセントで囲む形）は trigram が 0 個で索引が使えず、
             本番で **20.34 秒**かかっていた。だから照合の形そのものを
             buildNameMatch が切り替える（前方一致 / 語頭一致）。ここの並べ方の話とは別の層。

          ⚠️ ここで «KNN + LIMIT を内側に閉じる» 形（nearest と同じ形）にしてはいけない。
             店名が希少だと «近い順に舐めて 20 件そろうまで» が全件走査になる。

          ## 店名なし … 近傍枠（nearest）と同じ形

          絞り込みが半径しか無いので、KNN を内側に閉じて半径を外側で掛ける。
          同値である理由と注意点は nearest 側のコメントに書いてある。
        */
        
        SELECT r.id
        FROM restaurants r
        WHERE
          (
            r.name ILIKE ?
         OR r.name ILIKE ?
         OR r.name ILIKE ?
          )
          AND ST_DWithin(r.location, ST_SetSRID(ST_MakePoint(?, ?), 4326)::geography, ?)
        ORDER BY ST_Distance(r.location, ST_SetSRID(ST_MakePoint(?, ?), 4326)::geography) ASC LIMIT 20
      ),
      base AS (
        SELECT n.id, 0 AS tier FROM nearby n
      ),
      candidates AS (
        -- 入札・投稿数の集計は candidates の中で完結させる（レビュー集計と同じ GROUP BY に混ぜない）
        SELECT
          b.id,
          b.tier,
          
          (
            SELECT COUNT(*)::int
            FROM dishes d2
            JOIN dish_media dm2 ON dm2.dish_id = d2.id AND dm2.deleted_at IS NULL AND dm2.owner_store_id IS NULL
            WHERE d2.restaurant_id = b.id
          ) AS post_count,
          bid.total_cents,
          bid.max_end_date
        FROM base b
        
        JOIN LATERAL (
          SELECT
            COALESCE(SUM(rb.amount_cents), 0)::double precision AS total_cents,
            MAX(rb.end_date) AS max_end_date
          FROM restaurant_bids rb
          WHERE rb.restaurant_id = b.id
            AND rb.start_date <= CURRENT_DATE
            AND rb.end_date > CURRENT_DATE
            AND rb.status = 'paid'
        ) bid ON TRUE
      )
      SELECT
        r.id,
        r.google_place_id,
        r.name,
        r.name_language_code,
        r.latitude,
        r.longitude,
          r.image_path,
          -- #1779 address_components は SELECT しない（落とす列）
          r.created_at,
        -- #843 catalog 同期の metadata
        r.source_seed_id,
        r.source_names,
        r.source_row_hash,
        r.synced_at,
        -- #843 その行を誰が作ったか。9_1 の同期はこの値が 'pipeline' の行だけを上書きする
        r.created_by_source,
        r.address,
        r.country_code,
        r.subterritory_code,
        c.total_cents,
        c.max_end_date,
        agg.review_count,
        agg.average_rating
      FROM candidates c
      JOIN restaurants r
        ON r.id = c.id
      /*
        #1629 【設計】**レビュー集計も «候補 1 件ずつの LATERAL» で回す。**

        旧実装は LEFT JOIN dishes → LEFT JOIN dish_reviews → GROUP BY r.id だった。
        候補は limit 件しか無いのに、プランナが dish_reviews を Seq Scan して
        Hash Right Join するプランを選びうる（searchNearbySavedRestaurants で
        実際に踏み、それだけで 27 ms 使っていた。#1682）。dish_reviews が育つほど伸びる。

        LATERAL の集計副問い合わせは pull up されないので、**必ず候補ごとの
        idx_dishes_restaurant → idx_dish_reviews_alive_dish の nested loop になる**。

        集計は GROUP BY 無しなので必ず 1 行返る（ON TRUE で件数は変わらない。
        レビュー 0 件の店は review_count = 0 / average_rating = 0 になり、
        LEFT JOIN + GROUP BY だった旧実装と同じ値になる）。
      */
      JOIN LATERAL (
        SELECT
          COUNT(dr.id)::int                             AS review_count,
          COALESCE(AVG(dr.rating), 0)::double precision AS average_rating
        FROM dishes d
        JOIN dish_reviews dr
          -- #1513 削除済みレビューを件数・平均に混ぜない
          ON dr.dish_id = d.id AND dr.deleted_at IS NULL
        WHERE d.restaurant_id = r.id
      ) agg ON TRUE
      -- #2194 閉店した店舗を検索結果に出さない。候補が limit 件に決まったあとで判定する
      -- （前段へ入れると、索引で近い順に取り出す経路が使われなくなる）
      WHERE to_jsonb(r) ->> 'closed_at' IS NULL
      ORDER BY ST_Distance(r.location, ST_SetSRID(ST_MakePoint(?, ?), 4326)::geography) ASC
      LIMIT 20;
