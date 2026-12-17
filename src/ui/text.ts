/** 画面の文言（日本語・英語）。 */
export type Tr = (ja: string, en: string) => string;

export const translator = (locale: string): Tr => (ja, en) => (String(locale).toLowerCase().startsWith("ja") ? ja : en);

export function refusalText(t: Tr, code: string, detail: string): string {
  const known: Record<string, [string, string]> = {
    "not-ct": ["CT のシリーズだけに使えます。", "CT series only."],
    "no-volume": ["このシリーズから 3D のボリュームを作れません（1 枚だけ、間隔が不揃いなど）。", "Cannot build a 3D volume from this series."],
    "not-hu": ["画素値が HU に校正されていません。", "Pixel values are not calibrated in HU."],
    "no-geometry": ["患者座標（位置と向き）がありません。", "Patient geometry is missing."],
    "not-axial": ["横断像のシリーズで実行してください。", "Run on an axial series."],
    "air-tissue-not-separable": [
      "空気と体組織の CT 値が分かれません。CT 値の校正（値のずれ）や撮影範囲を確かめてください。",
      "Air and tissue values do not separate. Check HU calibration and the scan range.",
    ],
    "no-lung": ["肺野が見つかりません（0 % ではありません）。", "No lung was found (this is not 0 %)."],
    "mask-grid-mismatch": ["マスクと画像の格子が合いません。", "The mask does not match the image grid."],
    "not-segmented": ["先に肺野を抽出してください。", "Segment the lungs first."],
    "not-measured": ["先に解析してください。", "Run the analysis first."],
    "no-levels": ["断面（上・中・下）を 1 つ以上指定してください。", "Choose at least one level."],
    "tile-closed": ["対象のタイルが閉じられています。", "The target tile was closed."],
    "tile-changed": ["タイルの検査が変わったので保存していません。解析した検査をタイルに表示してから、開き直してください。", "The tile now shows another study. Nothing was saved."],
    "tags-unavailable": ["患者・検査の情報を読めません。", "Cannot read the patient and study information."],
    "desktop-only": ["PDF の作成はデスクトップ版だけで使えます。", "PDF output is available in the desktop app only."],
    "pdf-failed": ["PDF を作れませんでした。", "Could not create the PDF."],
    "no-dicom-pdf": ["この版の本体には DICOM-PDF の保存がありません。", "This version of the application cannot save DICOM-PDF."],
    busy: ["別の計算が実行中です。", "Another computation is running."],
    cancelled: ["取り消しました。", "Cancelled."],
    "store-conflict": ["記録が別の場所で更新されました。もう一度保存してください。", "The record changed elsewhere. Save again."],
  };
  const computeCodes: Record<string, [string, string]> = {
    "no-endpoint": ["環境設定 ＞ 外部の計算機 で計算機を登録してください。", "Register a compute endpoint in the settings."],
    "colab-signin-required": ["環境設定 ＞ 外部の計算機 で Google にログインしてください。", "Sign in to Google in the compute settings."],
    "local-unavailable": ["この PC の計算機を使えません。環境設定 ＞ 外部の計算機 を確かめてください。", "The local compute endpoint is unavailable."],
    "npz-duplicate-positions": ["同じ位置のスライスが 2 枚以上あります。1 回ぶんの撮影だけのシリーズで試してください。", "Duplicate slice positions."],
    "npz-uneven-spacing": ["スライスの間隔が揃っていません。", "Uneven slice spacing."],
  };
  if (code === "compute-refused" && computeCodes[detail]) return t(...computeCodes[detail]!);
  if (known[code]) return t(...known[code]!);
  return detail && detail !== code ? `${code}: ${detail}` : code;
}

export function flagText(t: Tr, flag: string): string {
  const m: Record<string, [string, string]> = {
    "touches-first-or-last-slice": ["肺が撮影範囲の端まで続いています（容積と指標は撮影範囲内の値）。", "The lungs reach the first or last slice."],
    "touches-fov-edge": ["肺が画像の左右・前後の端に接しています。", "The lungs touch the edge of the field of view."],
    "no-trachea": ["気管が見つかりません。気道が肺に含まれている可能性があります。", "Trachea not found; airways may be included."],
    "no-carina": ["気管の分岐部が見つかりません。", "Carina not found."],
    "airway-leak": ["気道の追跡が肺へ漏れかけた所で止めました。気道の周りを確かめてください。", "Airway tracking was stopped at a possible leak."],
    "single-lung": ["片側の肺だけが見つかりました。", "Only one lung was found."],
    "lungs-were-connected": ["左右の肺がつながっていたので分けました。境目を確かめてください。", "Connected lungs were split; check the boundary."],
    "split-at-midline": ["左右を正中で分けました。境目を確かめてください。", "Left and right were split at the midline."],
    "bronchi-not-excluded": ["気管支は除いていません（気管だけを除外）。", "Bronchi are not excluded (trachea only)."],
  };
  return m[flag] ? t(...m[flag]!) : flag;
}

export function warningText(t: Tr, warning: string): string {
  const m: Record<string, [string, string]> = {
    "thick-slice": ["スライス厚が 1.0 mm を超えています。低吸収域の割合は薄いスライスの値と比べられません。", "Slice thickness exceeds 1.0 mm."],
    "thickness-unknown": ["スライス厚が不明です。", "Slice thickness is unknown."],
    "contrast-recorded": ["造影剤の記録があります。造影は CT 値を変えます。", "A contrast agent is recorded."],
    "dose-above-profile": ["CTDIvol が 3 mGy を超えています（定量の指針の条件外。値は変わります）。", "CTDIvol exceeds 3 mGy."],
    "kernel-unverified": [
      "再構成関数の硬さは不明です。硬い関数や反復・深層学習の再構成は、低吸収域の割合を大きく変えます。",
      "Kernel hardness is unknown. Sharp kernels and IR/DL reconstructions change LAA% substantially.",
    ],
    "kernel-unknown": ["再構成関数の記録がありません。", "No convolution kernel is recorded."],
  };
  return m[warning] ? t(...m[warning]!) : warning;
}

/** 計算の途中の段階の表示名。知らない名前はそのまま出す。 */
export function stageText(t: Tr, stage: string): string {
  const slow = t("CPU のため数十分かかることがあります", "on CPU; this can take tens of minutes");
  const names: Record<string, string> = {
    upload: t("画像を送る準備", "preparing the upload"),
    start: t("計算機に接続", "connecting"),
    done: t("計算機の処理が終了", "compute finished"),
    download: t("結果を受け取っています", "downloading results"),
    density: t("指標を計算", "computing indices"),
    mip: t("MIP を作成", "building MIPs"),
    load: t("画像を読んでいます", "loading images"),
    setup: t("準備", "setting up"),
    packages: t("計算機の環境を確認", "checking packages"),
    prepared: t("画像を変換", "converting"),
    inference: t("推論を開始", "starting inference"),
    "lobes-gpu": t("肺葉を推論中・GPU", "segmenting lobes on GPU"),
    "lobes-cpu": `${t("肺葉を推論中", "segmenting lobes")}・${slow}`,
    "airways-gpu": t("気道を推論中・GPU", "segmenting airways on GPU"),
    "airways-cpu": `${t("気道を推論中", "segmenting airways")}・${slow}`,
    inferred: t("結果をまとめています", "collecting results"),
  };
  return names[stage] ?? stage;
}
