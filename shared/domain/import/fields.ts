/**
 * #2194 取り込みの種類と、それぞれが受け取る項目。見出しの言い方のゆれはここだけに足す。
 *
 * 【設計】
 * - 項目を知っているのはこのファイルだけ。列の自動の当てはめ・AI に渡す一覧・空のひな形・書き出しの見出しは
 *   全部ここを読むので、書き出したファイルは必ずそのまま取り込める。
 * - 見出しの言葉は headerKeys（全角・括弧・記号・大文字小文字を消した形）で書く。
 * - **同じ項目に当たる列が 2 つあるときは、先に書いた言葉の列を取る。** «予約日»（申し込んだ日のこともある）と
 *   «来店日» が並ぶ表で左の列を取ると、全部の予約が申し込んだ日に入る。
 * - DB に置き場の無いもの（住所・性別など）は項目にしない。店が選べば `extra`（メモに «見出し: 値» で足す）へ入る。
 */
import { headerKeys } from "./text";

export const IMPORT_KINDS = ["guests", "future_reservations", "past_reservations", "menus", "hours"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

/** 欄の中身の形。見出しで決められない・見出しが怪しいときに、値を見て確かめる */
export type ContentShape =
	| "phone"
	| "email"
	| "kana"
	| "name"
	| "date"
	| "time"
	| "date_time"
	| "party"
	| "number"
	| "price"
	| "flag"
	| "status"
	| "tax"
	| "day"
	| "time_range";

export type FieldDefinition = {
	id: string;
	/** ひな形と書き出しの見出し（日本語） */
	label: string;
	/** 見出しがこの言葉そのもの。先に書いたものほど、この項目だとはっきり言っている */
	words: string;
	/** 見出しがこの形を含む（言葉で当たらなかったときだけ使う） */
	pattern?: RegExp;
	/** この形を含む見出しには当てない。括弧の中（«お名前（セイ）» の «セイ»）にも効く */
	avoid?: RegExp;
	shape?: ContentShape;
	/** 見出しが無くても、中身だけで当ててよいか */
	isGuessableByContent?: boolean;
	/** 2 つ以上の列を当ててよいか */
	isRepeatable?: boolean;
	/** 店の入力の手本（ひな形の 1 行目） */
	example?: string;
};

const PHONE_WORDS =
	"電話番号,電話,お電話番号,携帯電話,携帯,携帯番号,携帯電話番号,連絡先,連絡先電話番号,ご連絡先,ご連絡先電話番号,自宅電話,自宅電話番号," +
	"固定電話,固定電話番号,電話番号1,電話1,tel1,tel,telno,phone,phonenumber,mobile,mobilephone,mobilenumber,cell,予約者電話番号,お客様電話番号,顧客電話番号,お客様電話";

const NAME_WORDS =
	"氏名,名前,お名前,お客様名,お客さま名,客名,顧客名,顧客氏名,お客様氏名,予約者名,予約者氏名,予約名,ご予約者名,ご予約名,会員名,会員氏名,代表者名,代表者氏名,宛名,姓名,氏名漢字,漢字氏名,お名前漢字,来店者名," +
	"name,fullname,customername,guestname,guest,customer,contactname";
const KANA_WORDS =
	"フリガナ,ふりがな,カナ,かな,氏名カナ,氏名かな,氏名フリガナ,氏名ふりがな,お名前カナ,お名前かな,お名前フリガナ,お名前ふりがな,名前カナ,名前かな,名前フリガナ,ヨミガナ,よみがな,読み仮名,読みがな,ヨミ,よみ,読み," +
	"予約名カナ,カナ氏名,氏名全角カナ,kana,namekana,furigana";
/** «お名前（姓）» «氏名（セイ）» «お客様名（カナ）»。元の言葉と、名前のどの部分かの組み合わせ */
const NAME_BASES =
	"氏名,名前,お名前,お客様名,お客様氏名,お客様,顧客名,顧客氏名,顧客,予約者名,予約者氏名,予約者,会員名,会員氏名,代表者名,代表者";
const combine = (heads: string, tails: string) =>
	heads
		.split(",")
		.flatMap((head) => tails.split(",").map((tail) => head + tail))
		.join(",");
const KANA_HEADS = `${combine(NAME_BASES, "カナ,かな,フリガナ,ふりがな,ヨミ,よみ,ヨミガナ,よみがな,読み")},カナ,かな,フリガナ,ふりがな,ヨミガナ,よみがな,読み`;

const NOTE_WORDS =
	"メモ,備考,備考欄,備考1,特記事項,特記,店舗メモ,店内メモ,社内メモ,スタッフメモ,管理メモ,内部メモ,コメント,注意事項,その他,note,notes,memo,remarks,comment,comments";

const person: readonly FieldDefinition[] = [
	{
		id: "name",
		label: "氏名",
		words: NAME_WORDS,
		pattern: /(?:氏名|名前|客様?名|予約者)/,
		avoid:
			/カナ|かな|ガナ|がな|ヨミ|よみ|読み|セイ|せい|メイ|めい|姓|[(（]名[)）]|^名$|会社|法人|団体|店|コース|担当|卓|席|電話|メール|番号|回数|人数|英|ローマ/,
		shape: "name",
		isGuessableByContent: true,
		example: "見本 花子",
	},
	{
		id: "last_name",
		label: "姓",
		words: `姓,苗字,名字,氏,姓漢字,${combine(NAME_BASES, "姓,苗字,名字,姓漢字")},lastname,familyname,surname`,
		avoid: /カナ|かな|ガナ|がな|ヨミ|よみ|読み|英|ローマ/,
	},
	{
		id: "first_name",
		label: "名",
		words: `名,名漢字,${combine(NAME_BASES, "名,名漢字")},firstname,givenname`,
		avoid: /カナ|かな|ガナ|がな|ヨミ|よみ|読み|英|ローマ/,
	},
	{
		id: "name_kana",
		label: "フリガナ",
		words: `${KANA_WORDS},${combine(NAME_BASES, "カナ,かな,フリガナ,ふりがな,全角カナ,半角カナ,ヨミ,よみ,ヨミガナ,よみがな,読み")}`,
		pattern: /カナ|かな|フリガナ|ふりがな|ヨミ|よみ/,
		avoid: /会社|店|姓|セイ|せい|メイ|めい|[(（]名[)）]|^名$/,
		shape: "kana",
		isGuessableByContent: true,
		example: "ミホン ハナコ",
	},
	{
		id: "last_name_kana",
		label: "セイ",
		words:
			`セイ,せい,姓カナ,姓かな,姓フリガナ,姓ふりがな,姓ヨミ,${combine(NAME_BASES, "セイ,せい,姓カナ,姓かな,姓フリガナ,姓ふりがな")},` +
			`${combine(KANA_HEADS, "姓,セイ,せい")},lastnamekana`,
	},
	{
		id: "first_name_kana",
		label: "メイ",
		words:
			`メイ,めい,名カナ,名かな,名フリガナ,名ふりがな,カナ名前,名ヨミ,${combine(NAME_BASES, "メイ,めい,名カナ,名かな,名フリガナ,名ふりがな")},` +
			`${combine(KANA_HEADS, "名,メイ,めい")},firstnamekana`,
	},
	{
		id: "company",
		label: "会社名",
		words:
			"会社名,会社,法人名,勤務先,勤務先名,企業名,団体名,会社団体名,会社名団体名,所属,屋号,company,companyname,organization,organisation",
		avoid: /カナ|かな|電話/,
		example: "",
	},
	{
		id: "phone",
		label: "電話番号",
		words: PHONE_WORDS,
		pattern: /電話|携帯|tel|phone|mobile/,
		avoid: /メール|mail|fax|確認|有無|回数/,
		shape: "phone",
		isGuessableByContent: true,
		example: "090-0000-0001",
	},
	{
		id: "phone2",
		label: "電話番号2",
		words: `電話番号2,電話2,tel2,phone2,連絡先2,勤務先電話,勤務先電話番号,会社電話,会社電話番号,その他電話番号,緊急連絡先,${PHONE_WORDS}`,
		pattern: /電話|携帯|tel|phone|mobile/,
		avoid: /メール|mail|fax|確認|有無|回数/,
		shape: "phone",
	},
	{
		id: "email",
		label: "メールアドレス",
		words:
			"メールアドレス,メール,eメール,eメールアドレス,emailアドレス,pcメール,携帯メール,携帯メールアドレス,アドレス,email,mail,mailaddress,emailaddress",
		pattern: /メール|mail/,
		avoid: /配信|許可|停止|希望|可否|拒否|送信|同意|マガジン|メルマガ/,
		shape: "email",
		isGuessableByContent: true,
		example: "hanako@example.com",
	},
	{
		id: "allergies",
		label: "アレルギー",
		words:
			"アレルギー,アレルギー情報,アレルギー食材,食物アレルギー,アレルギー苦手食材,アレルギー有無,allergy,allergies",
		pattern: /アレルギー|allerg/,
		example: "えび、そば",
	},
	{
		id: "tags",
		label: "タグ",
		words:
			"印,タグ,ラベル,属性,分類,顧客区分,会員区分,顧客ランク,会員ランク,ランク,顧客分類,グループ,顧客タイプ,会員種別,顧客種別,客層,tag,tags,label,labels,rank,segment",
	},
];

const extra: FieldDefinition = {
	id: "extra",
	label: "メモに追記",
	words: "",
	isRepeatable: true,
};

const guests: readonly FieldDefinition[] = [
	{
		id: "external_id",
		label: "顧客番号",
		words:
			"顧客番号,顧客id,顧客コード,顧客no,お客様番号,お客様id,お客様コード,会員番号,会員id,会員no,会員コード,管理番号,整理番号,no,id,番号,customerid,customerno,guestid,memberid",
	},
	...person,
	{
		id: "birthday",
		label: "誕生日",
		words: "誕生日,生年月日,お誕生日,生年月日西暦,生年月日和暦,バースデー,birthday,birthdate,dateofbirth,dob",
		pattern: /誕生日|生年月日|birth/,
		shape: "date",
		example: "1990-01-01",
	},
	{
		id: "preferences",
		label: "好み",
		words:
			"好み,お好み,嗜好,好きなもの,好物,苦手,苦手なもの,苦手食材,嫌いなもの,ng食材,席の好み,好みの席,お席の好み,preference,preferences",
		pattern: /好み|苦手|嗜好/,
		avoid: /アレルギー/,
		example: "窓ぎわの席",
	},
	{
		id: "note",
		label: "メモ",
		words: `${NOTE_WORDS},顧客メモ,お客様メモ,顧客備考,お客様備考,顧客情報メモ,お客様情報,顧客情報`,
		pattern: /メモ|備考|memo|remark/,
		example: "",
	},
	{ id: "is_vip", label: "重要顧客", words: "大切な客,vip,常連,常連客,お得意様,得意客,上得意,重要顧客", shape: "flag" },
	{
		id: "is_blocked",
		label: "お断り",
		words:
			"お断り,ブラックリスト,出入り禁止,出禁,来店拒否,予約拒否,予約不可,ng客,要注意,要注意客,注意客,blocked,blacklist",
		pattern: /出入り?禁止|出禁|(?:入店|来店|予約|利用)(?:お断り|拒否|禁止)/,
		avoid: /理由|日$|備考|メモ/,
		shape: "flag",
	},
	{
		id: "visit_count",
		label: "来店回数",
		words:
			"来店回数,ご来店回数,来店数,来店,累計来店回数,総来店回数,来店回数合計,利用回数,ご利用回数,訪問回数,回数,visits,visitcount,numberofvisits,visit",
		pattern: /来店回数|来店数|利用回数|visits/,
		shape: "number",
		example: "3",
	},
	{
		id: "no_show_count",
		label: "無断キャンセル回数",
		words: "無断キャンセル回数,無断キャンセル,無断キャンセル数,ノーショー,ノーショー回数,noshow,noshows,noshowcount",
		shape: "number",
	},
	{
		id: "cancel_count",
		label: "キャンセル回数",
		words: "キャンセル回数,キャンセル数,キャンセル,取消回数,取消数,cancels,cancelcount,cancellations",
		shape: "number",
	},
	{
		id: "first_visit_on",
		label: "初回来店日",
		words:
			"初めての来店,初回来店日,初来店日,初回来店,初来店,初回利用日,初回来店日時,初回予約日,firstvisit,firstvisitdate",
		shape: "date",
	},
	{
		id: "last_visit_on",
		label: "最終来店日",
		words:
			"最後の来店,最終来店日,最終来店,最終来店日時,前回来店日,前回来店,最終利用日,最新来店日,直近来店日,直近の来店日,来店日,lastvisit,lastvisitdate,lastvisited",
		shape: "date",
		example: "2026-11-03",
	},
	{
		id: "marketing_opt_in",
		label: "お知らせの同意",
		words:
			"お知らせの同意,メルマガ,メルマガ配信,メルマガ希望,メルマガ受信,メール配信,メール配信可否,メール配信許可,メール受信,配信許可,配信希望,配信可否,配信同意,お知らせ配信,案内希望,dm,dm可否,dm希望,dm送付,dm許可,広告の同意,optin,newsletter,marketingoptin",
		pattern: /(?:メルマガ|配信|dm|案内).*(?:可|許可|希望|同意)/,
		avoid: /日|停止|拒否|不要|解除|退会/,
		shape: "flag",
	},
	{
		id: "marketing_agreed_on",
		label: "お知らせに同意した日",
		words:
			"お知らせに同意した日,同意日,同意日時,配信同意日,配信同意日時,配信許可日,メルマガ登録日,メルマガ登録日時,配信登録日,許諾日,同意取得日,同意した日,optindate,optedinat",
		shape: "date",
	},
	{
		id: "marketing_opt_out",
		label: "お知らせを断った",
		words:
			"お知らせを断った,配信停止,配信停止希望,配信停止日,配信停止日時,メール配信停止,メール配信停止日,メルマガ停止,メルマガ停止日,メルマガ解除,メルマガ解除日," +
			"配信解除,配信解除日,配信拒否,配信拒否日,メール拒否,メール不要,dm不要,dm拒否,dm停止,停止日,解除日,退会,退会日,退会日時,退会済,optout,optoutdate,optedoutat," +
			"unsubscribed,unsubscribe,unsubscribedat",
		pattern: /(?:メルマガ|配信|受信|dm|メール|お知らせ|案内).*(?:停止|拒否|不要|解除|退会)/,
		shape: "flag",
	},
	extra,
];

const reservations: readonly FieldDefinition[] = [
	{
		id: "external_id",
		label: "予約番号",
		words:
			"予約番号,予約id,予約no,予約コード,ご予約番号,受付番号,管理番号,no,id,番号,reservationid,reservationno,bookingid,bookingno,bookingreference",
	},
	{
		id: "date",
		label: "日付",
		words:
			"来店日,ご来店日,来店予定日,来店年月日,利用日,ご利用日,visitdate,日付,営業日,年月日,date,予約日,ご予約日,予約年月日,reservationdate,bookingdate",
		pattern: /来店.*日|予約.*日|利用.*日/,
		avoid: /受付|申込|登録|作成|更新|キャンセル|取消|時/,
		shape: "date",
		isGuessableByContent: true,
		example: "2026-12-31",
	},
	{
		id: "time",
		label: "時刻",
		words:
			"来店時間,ご来店時間,来店時刻,来店予定時刻,visittime,時刻,開始時間,開始時刻,開始,予約時間,ご予約時間,予約時刻,時間,入店時間,入店時刻,利用時間,time,starttime,start,reservationtime",
		pattern: /(?:来店|予約|開始|入店).*(?:時間|時刻)/,
		avoid: /終了|退店|滞在|受付|登録|作成|日時/,
		shape: "time",
		isGuessableByContent: true,
		example: "18:00",
	},
	{
		id: "date_time",
		label: "予約日時",
		words:
			"来店日時,ご来店日時,来店予定日時,利用日時,ご利用日時,visitdatetime,開始日時,日時,予約日時,ご予約日時,入店日時,datetime,startat,startdatetime",
		pattern: /(?:来店|予約|利用|開始).*日時/,
		avoid: /受付|申込|登録|作成|更新|キャンセル|取消|終了/,
		shape: "date_time",
		isGuessableByContent: true,
	},
	{
		id: "end_time",
		label: "終了時刻",
		words:
			"終わりの時刻,終了時間,終了時刻,終了,終了予定,終了予定時刻,退店時間,退店時刻,退店予定時刻,退店予定,endtime,end",
		shape: "time",
	},
	{
		id: "duration",
		label: "滞在時間（分）",
		words: "滞在の分数,滞在時間,滞在,利用時間分,席時間,所要時間,時間分,滞在時間分,duration,durationminutes",
	},
	{
		id: "party",
		label: "人数",
		words:
			"人数,ご人数,予約人数,ご予約人数,来店人数,ご来店人数,合計人数,総人数,利用人数,名数,人数合計,party,partysize,guests,covers,pax,numberofguests",
		pattern: /人数/,
		avoid: /大人|子|小人|幼児/,
		shape: "party",
		isGuessableByContent: true,
		example: "4",
	},
	{ id: "adults", label: "大人", words: "大人,大人人数,人数大人,おとな,成人,adult,adults", shape: "party" },
	{
		id: "children",
		label: "子ども",
		words:
			"子ども,子供,子供人数,子ども人数,人数子供,人数子ども,こども,小人,お子様,お子様人数,小児,うち子供,うち子ども,child,children,kids",
		shape: "party",
	},
	...person,
	{
		id: "course",
		label: "コース",
		words:
			"コース,コース名,ご予約コース,予約コース,プラン,プラン名,メニュー,メニュー名,ご注文コース,course,coursename,plan,menu",
		pattern: /コース|プラン/,
		avoid: /金額|料金|単価|数|価格/,
	},
	{ id: "course_count", label: "コース数", words: "コースの数,コース数,コース数量,数量,コース人数,quantity,qty" },
	{
		id: "course_price",
		label: "コース価格",
		words: "コースの値段,コース料金,コース単価,コース金額,コース価格,単価,courseprice",
		shape: "price",
	},
	{
		id: "table",
		label: "テーブル",
		words:
			"卓,卓番,卓番号,卓名,テーブル,テーブル番号,テーブル名,テーブルno,席,席番号,席名,座席,座席番号,お席,配席,table,tablename,tableno,tables,seat",
	},
	{
		id: "status",
		label: "予約ステータス",
		words:
			"状態,ステータス,予約ステータス,予約状態,予約状況,来店状況,来店ステータス,状況,status,reservationstatus,state",
		shape: "status",
	},
	{
		id: "source",
		label: "予約経路",
		words:
			"経路,予約経路,受付経路,予約方法,受付方法,申込経路,流入経路,媒体,媒体名,予約媒体,予約元,予約サイト,チャネル,予約ルート,source,channel,media",
		avoid: /番号/,
	},
	{
		id: "guest_request",
		label: "ご要望",
		words:
			"ご要望,要望,お客様要望,お客様からの要望,お客様ご要望,ご要望欄,リクエスト,ご連絡事項,連絡事項,メッセージ,お客様コメント,request,requests,specialrequest,specialrequests,message",
		pattern: /要望|リクエスト|request/,
	},
	{
		id: "staff_note",
		label: "予約メモ",
		words: `店のメモ,予約メモ,予約備考,${NOTE_WORDS}`,
		pattern: /メモ|備考|memo|remark/,
	},
	{
		id: "occasion",
		label: "利用目的",
		words: "目的,ご利用目的,利用目的,利用シーン,ご利用シーン,シーン,お祝い,記念日,occasion,purpose",
	},
	{
		id: "bill",
		label: "会計額",
		words:
			"会計額,会計金額,お会計,会計,売上,売上金額,利用金額,ご利用金額,合計金額,支払金額,お支払い金額,金額,bill,amount,total,sales",
		pattern: /会計.*額|売上/,
		shape: "price",
	},
	{
		id: "received_at",
		label: "受付日時",
		words:
			"受付日時,受付日,予約受付日,予約受付日時,申込日,申込日時,予約申込日,予約申込日時,予約した日,予約した日時,登録日,登録日時,作成日,作成日時,createdat,created,bookedat," +
			// «来店日» が別にある表の «予約日» は、申し込んだ日（columns.ts が見分ける）
			"予約日時,ご予約日時,予約日,ご予約日,予約年月日,bookingdate,reservationdate",
		pattern: /(?:受付|申込|登録|作成).*日/,
		shape: "date",
	},
	{
		id: "staff",
		label: "担当",
		words: "担当,担当者,担当者名,受付担当,受付担当者,受付者,スタッフ,スタッフ名,予約担当者,staff,staffname",
		pattern: /担当/,
	},
	extra,
];

const menus: readonly FieldDefinition[] = [
	{
		id: "item_id",
		label: "商品番号",
		words:
			"品の番号,商品id,商品番号,商品コード,商品no,メニューid,メニュー番号,メニューコード,品番,no,id,番号,itemid,sku,code",
	},
	{
		id: "serving_slots",
		label: "提供の時間帯",
		words:
			"提供の時間帯,提供時間帯,提供時間,時間帯,メニュー,メニュー表,メニューの種類,メニュー種別,メニューブック,グランドメニュー,menu,menuname,servingtime",
		avoid: /番号|価格|料金|説明/,
		example: "終日",
	},
	{
		id: "section",
		label: "見出し",
		words:
			"区分,カテゴリ,カテゴリー,カテゴリ名,カテゴリー名,メニューカテゴリ,商品カテゴリ,分類,大分類,部門,部門名,ジャンル,グループ,セクション,見出し,category,section,group,department",
		pattern: /カテゴリ|分類/,
		example: "前菜",
	},
	{
		id: "name",
		label: "料理名",
		words:
			"品名,商品名,メニュー名,料理名,品目,名称,名前,商品,料理,アイテム名,メニュー名称,item,itemname,name,dish,product,productname",
		pattern: /品名|商品名|料理名|メニュー名/,
		avoid: /英|カナ|かな|カテゴリ|分類/,
		example: "季節のサラダ",
	},
	{
		id: "name_en",
		label: "料理名（英語）",
		words: "品名英語,英語名,英語品名,英語表記,商品名英語,メニュー名英語,料理名英語,英名,nameen,englishname",
	},
	{
		id: "description",
		label: "説明",
		words: "説明,商品説明,説明文,メニュー説明,品の説明,紹介文,内容,備考,コメント,description,details",
		pattern: /説明|紹介/,
		avoid: /英/,
		example: "",
	},
	{
		id: "description_en",
		label: "説明（英語）",
		words: "説明英語,英語説明,商品説明英語,英語の説明,descriptionen,englishdescription",
	},
	{
		id: "price",
		label: "価格",
		words:
			"値段,価格,金額,単価,料金,販売価格,売価,定価,店内価格,店内,イートイン価格,イートイン,標準価格,税込価格,税込金額,税抜価格,税抜金額,税込,税抜,本体価格,価格円,値段円,price,unitprice,amount",
		pattern: /価格|値段|金額|単価|売価|料金/,
		avoid: /原価|仕入|持ち?帰|テイクアウト|配達|デリバリー|takeout|delivery|takeaway/,
		shape: "price",
		isGuessableByContent: true,
		example: "880",
	},
	{
		id: "lunch_price",
		label: "ランチの価格",
		words:
			"昼の値段,昼の価格,昼価格,昼の料金,昼,ランチ価格,ランチの価格,ランチ料金,ランチ金額,ランチ単価,ランチ,lunchprice,lunch",
		pattern: /(?:ランチ|昼|lunch).*(?:価格|値段|金額|料金|単価)|(?:価格|値段|金額|料金|単価).*(?:ランチ|昼|lunch)/,
		avoid: /持ち?帰|テイクアウト|配達|デリバリー|takeout|delivery|takeaway/,
		shape: "price",
	},
	{
		id: "takeout_price",
		label: "持ち帰り価格",
		words:
			"持ち帰りの値段,持ち帰り,持帰り,持ち帰り価格,持帰価格,テイクアウト,テイクアウト価格,takeout,takeoutprice,takeaway",
		pattern:
			/(?:持ち?帰|テイクアウト|takeout|takeaway).*(?:価格|値段|金額|料金|単価|税)|(?:価格|値段|金額|料金|単価).*(?:持ち?帰|テイクアウト)/,
		shape: "price",
	},
	{
		id: "delivery_price",
		label: "配達価格",
		words: "配達の値段,配達,配達価格,デリバリー,デリバリー価格,delivery,deliveryprice",
		pattern:
			/(?:配達|デリバリー|delivery).*(?:価格|値段|金額|料金|単価|税)|(?:価格|値段|金額|料金|単価).*(?:配達|デリバリー)/,
		shape: "price",
	},
	{
		id: "tax",
		label: "税区分",
		words: "税,税込税抜,税抜税込,税区分,税込,内税外税,課税区分,税の扱い,税表示,消費税,tax,taxincluded,taxtype",
		shape: "tax",
	},
	{
		id: "price_note",
		label: "価格の表記",
		words: "価格の表記,値段の書き方,価格備考,値段の備考,価格表示,単位,pricenote,unit",
	},
	{
		id: "sizes",
		label: "サイズ別の価格",
		words: "サイズ別の価格,大きさと値段,サイズ,サイズ別価格,サイズと価格,大きさ,sizes,size",
	},
	{
		id: "is_alcohol",
		label: "酒類",
		words: "酒,お酒,酒類,アルコール,アルコール有無,酒類区分,alcohol,isalcohol",
		shape: "flag",
	},
	{
		id: "allergens",
		label: "アレルギー（使用）",
		words:
			"アレルギー,アレルギー使用,アレルギー使っている,アレルゲン,アレルギー表示,アレルギー物質,アレルギー情報,特定原材料,特定原材料等,allergen,allergens,allergy",
		pattern: /アレルギー|アレルゲン|特定原材料|allerg/,
		avoid: /同じ厨房|確認|コンタミ/,
	},
	{
		id: "may_contain",
		label: "アレルギー（同じ厨房で使用）",
		words:
			"アレルギー同じ厨房で使用,アレルギー同じ厨房,同じ厨房,コンタミ,コンタミネーション,混入の可能性,同一設備,maycontain,traces",
		pattern: /同じ厨房|コンタミ|混入/,
	},
	{
		id: "allergen_status",
		label: "アレルギーの確認",
		words: "アレルギーの確認,アレルギー確認,アレルギー確認状況,allergenstatus",
	},
	{ id: "labels", label: "ラベル", words: "印,ラベル,タグ,アイコン,マーク,特徴,label,labels,tag,tags" },
	{
		id: "is_signature",
		label: "おすすめ",
		words: "おすすめ,オススメ,お勧め,看板,看板メニュー,名物,人気,一押し,イチオシ,signature,recommended,featured",
		shape: "flag",
	},
	{ id: "is_hidden", label: "非公開", words: "非公開,出さない,非表示,hidden,ishidden", shape: "flag" },
	{
		id: "is_visible",
		label: "公開",
		words: "公開,出す,表示,表示有無,公開状態,販売中,販売状態,visible,published,active",
		shape: "flag",
	},
];

const DAY_COLUMNS = ["日", "月", "火", "水", "木", "金", "土"] as const;
const DAY_COLUMNS_EN = [
	"sun,sunday",
	"mon,monday",
	"tue,tuesday",
	"wed,wednesday",
	"thu,thursday",
	"fri,friday",
	"sat,saturday",
];

const hours: readonly FieldDefinition[] = [
	{
		id: "store",
		label: "店舗",
		words: "店,店名,店舗,店舗名,お店,店舗コード,店番,店舗id,store,storename,shop,shopname,location",
		pattern: /店舗?名|店舗/,
		example: "見本 本店",
	},
	{
		id: "day",
		label: "曜日",
		words: "曜日,営業曜日,営業日,対象曜日,day,dayofweek,weekday,days",
		pattern: /曜日/,
		avoid: /定休/,
		shape: "day",
		isGuessableByContent: true,
		example: "月",
	},
	{
		id: "date",
		label: "日付",
		words: "日付,営業日,対象日,特別営業日,臨時休業日,date",
		shape: "date",
		isGuessableByContent: true,
	},
	{
		id: "range",
		label: "営業時間",
		words: "営業時間,時間,時間帯,営業,ランチ営業時間,昼,昼営業,ランチ,昼の営業,ランチタイム,hours,openinghours,lunch",
		pattern: /営業時間/,
		avoid: /夜|ディナー/,
		shape: "time_range",
		isGuessableByContent: true,
		example: "11:30-14:00",
	},
	{
		id: "range2",
		label: "営業時間2",
		words:
			"営業時間2,ディナー営業時間,営業時間ディナー,夜の営業時間,営業時間夜,夜,夜営業,ディナー,夜の営業,ディナータイム,dinner",
		shape: "time_range",
		example: "17:00-23:00",
	},
	{
		id: "open",
		label: "開店",
		words:
			"開店,開店時間,開店時刻,営業開始,オープン,開始,開始時間,開始時刻,open,opens,opentime,opensat,start,from,開店1,開始1",
		avoid: /夜|ディナー/,
		shape: "time",
	},
	{
		id: "close",
		label: "閉店",
		words:
			"閉店,閉店時間,閉店時刻,営業終了,クローズ,終了,終了時間,終了時刻,close,closes,closetime,closesat,end,to,閉店1,終了1",
		avoid: /夜|ディナー/,
		shape: "time",
	},
	{
		id: "open2",
		label: "開店2",
		words: `開店2,開始2,夜開店,夜開始,ディナー開始,${combine("開店,開店時間,開店時刻,開始,開始時間,オープン", "夜,ディナー")},open2`,
		shape: "time",
	},
	{
		id: "close2",
		label: "閉店2",
		words: `閉店2,終了2,夜閉店,夜終了,ディナー終了,${combine("閉店,閉店時間,閉店時刻,終了,終了時間,クローズ", "夜,ディナー")},close2`,
		shape: "time",
	},
	{
		id: "last_order",
		label: "ラストオーダー",
		words: "ラストオーダー,lo,ラストオーダー時刻,ラストオーダー時間,最終入店,最終受付,lastorder",
		shape: "time",
	},
	{
		id: "is_closed",
		label: "休み",
		words: "休み,定休,定休日,休業,休日,休業日,店休日,お休み,closed,isclosed",
		pattern: /定休|休業/,
	},
	// 1 行 1 店で、曜日が横に並ぶ形
	...DAY_COLUMNS.map(
		(day, index): FieldDefinition => ({
			id: `day_${index}`,
			label: day,
			words: `${day},${day}曜,${day}曜日,${DAY_COLUMNS_EN[index]}`,
		}),
	),
	{ id: "day_holiday", label: "祝日", words: "祝日,祝,祝祭日,holiday,holidays" },
];

export const IMPORT_FIELDS: Readonly<Record<ImportKind, readonly FieldDefinition[]>> = {
	guests,
	future_reservations: reservations,
	past_reservations: reservations,
	menus,
	hours,
};

const WIDE_DAYS = Array.from({ length: 7 }, (_, i) => `day_${i}`);

/** それぞれの組のどれか 1 つが当たっていないと、取り込みを始められない */
export const REQUIRED_FIELDS: Readonly<Record<ImportKind, readonly (readonly string[])[]>> = {
	guests: [["name", "last_name", "name_kana", "last_name_kana", "company"]],
	future_reservations: [
		["date", "date_time"],
		["time", "date_time"],
		["party", "adults"],
	],
	// 人数は DB で必須。無いまま始めると、全部の行が «入れられない» になる
	past_reservations: [
		["date", "date_time"],
		["party", "adults"],
	],
	menus: [["name"]],
	hours: [
		["day", "date", "is_closed", ...WIDE_DAYS],
		["range", "range2", "open", "open2", "is_closed", ...WIDE_DAYS],
		["range", "range2", "open", "open2", "day", "date", ...WIDE_DAYS],
	],
};

/** 片方の列だけでは読めない組。左があれば右も要る */
export const REQUIRED_PAIRS: Readonly<Partial<Record<ImportKind, readonly (readonly [string, string])[]>>> = {
	hours: [
		["open", "close"],
		["close", "open"],
		["open2", "close2"],
		["close2", "open2"],
	],
};

/** words は «見出しの鍵 → 何番目の言葉か» */
type Vocabulary = { definition: FieldDefinition; words: ReadonlyMap<string, number> };
const vocabularies = new Map<ImportKind, readonly Vocabulary[]>();

/** 項目と、見出しの言葉の集まり */
export function vocabularyOf(kind: ImportKind): readonly Vocabulary[] {
	let found = vocabularies.get(kind);
	if (!found) {
		found = IMPORT_FIELDS[kind].map((definition) => {
			const words = new Map<string, number>();
			for (const word of [...definition.words.split(","), definition.label]) {
				const key = headerKeys(word).full;
				if (key !== "" && !words.has(key)) words.set(key, words.size);
			}
			return { definition, words };
		});
		vocabularies.set(kind, found);
	}
	return found;
}

/** 見出しの言葉として知っているか */
export function isKnownHeader(header: string, kinds: readonly ImportKind[] = IMPORT_KINDS): boolean {
	const { full, bare } = headerKeys(header);
	if (full === "") return false;
	return kinds.some((kind) => vocabularyOf(kind).some(({ words }) => words.has(full) || words.has(bare)));
}

/** 知っている欄の数 */
export function countHeaderHits(cells: readonly string[], kind?: ImportKind): number {
	const kinds = kind ? [kind] : IMPORT_KINDS;
	return cells.filter((cell) => isKnownHeader(cell, kinds)).length;
}

/** ひな形の見本の行だと分かる印を付ける列。人が «書き換える所» だと気づく列にする */
export const EXAMPLE_FIELD: Readonly<Record<ImportKind, string>> = {
	guests: "name",
	future_reservations: "name",
	past_reservations: "name",
	menus: "name",
	hours: "store",
};

/** ひな形に書く見本の値 */
export function exampleOf(kind: ImportKind, field: string): string {
	const example = IMPORT_FIELDS[kind].find(({ id }) => id === field)?.example ?? "";
	return field === EXAMPLE_FIELD[kind] ? `${example}（記入例）` : example;
}
