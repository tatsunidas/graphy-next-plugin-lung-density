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
    "zone-order": ["肺野の境界が逆です。中の上端は中の下端より頭側にしてください。", "The zone boundaries are reversed: the top of the middle zone must be above its bottom."],
    "zone-outside": ["肺野の境界が肺の範囲の外です。肺のある高さの中で指定してください。", "A zone boundary is outside the lung extent. Choose a level within the lungs."],
    "tile-closed": ["対象のタイルが閉じられています。", "The target tile was closed."],
    "tile-changed": ["タイルの検査が変わったので保存していません。解析した検査をタイルに表示してから、開き直してください。", "The tile now shows another study. Nothing was saved."],
    "tags-unavailable": ["患者・検査の情報を読めません。", "Cannot read the patient and study information."],
    "desktop-only": ["PDF の作成はデスクトップ版だけで使えます。", "PDF output is available in the desktop app only."],
    "pdf-failed": ["PDF を作れませんでした。", "Could not create the PDF."],
    "no-dicom-pdf": ["この版の本体には DICOM-PDF の保存がありません。", "This version of the application cannot save DICOM-PDF."],
    "orch-unavailable": [
      "この本体では他のプラグインを呼べません（0.10.0 以降が必要）。本体を更新するか、別の方法を選んでください。",
      "This application cannot call other plugins (0.10.0 or later is required). Update it or choose another method.",
    ],
    "orch-call": [
      "AI オーケストレータを呼べませんでした。AI オーケストレータが入っているか、プラグインの管理画面で確かめてください。",
      "Could not call the AI Orchestrator. Check that it is installed in the plugin manager.",
    ],
    "orch-no-provider": [
      "肺葉を分割できる AI モデルのプラグインがありません（MONAI Bundle 0.3.0 以降が必要）。導入してからもう一度実行するか、別の方法を選んでください。",
      "No AI-model plugin can segment lobes (MONAI Bundle 0.3.0 or later is required). Install it, or choose another method.",
    ],
    "orch-env": [
      "計算機の準備が足りません。画像は送っていません。MONAI Bundle の窓で環境を確認し、案内のコマンドを実行してからもう一度実行してください。",
      "The compute environment is not ready. No image was sent. Check it in the MONAI Bundle window, run the shown command, and try again.",
    ],
    "orch-contract": [
      "AI モデルのプラグインの結果が、AI オーケストレータの契約に合わないため使いません（補正していません）。プラグインの更新を確かめてください。",
      "The AI-model plugin's result does not match the orchestrator contract and was not used (nothing was corrected). Check for plugin updates.",
    ],
    "orch-failed": [
      "AI オーケストレータ経由の肺葉の分割に失敗しました。別の方法を選ぶこともできます。",
      "Lobe segmentation via the AI Orchestrator failed. You can choose another method.",
    ],
    "orch-bad-result": [
      "AI オーケストレータの結果を読めません。プラグインの更新を確かめてください。",
      "Could not read the AI Orchestrator's result. Check for plugin updates.",
    ],
    "orch-no-masks": [
      "分割の結果のマスクが ROI マネージャに見つかりません。もう一度実行してください。",
      "The result masks were not found in the ROI manager. Run again.",
    ],
    "norm-conditions": ["基準の記録と、この系列の撮影条件が合わないため計算しません。", "The reference record does not match this series; nothing was computed."],
    "norm-no-lung": ["肺野が無いため、正規化できません。", "No lung; cannot normalize."],
    "norm-flat-band": ["肺の中に模様が無い帯があるため、帯の強さを測れません（値は出しません）。", "A band has no texture inside the lungs; band strengths cannot be measured (no value is shown)."],
    "norm-not-converged": ["正規化の計算が収束しませんでした。値は出しません（基準の系列とこの系列の条件が大きく違う可能性があります）。", "The normalization did not converge. No value is shown (the reference and this series may differ too much)."],
    "norm-bad-reference": ["基準の記録の値が正しくありません。登録し直してください。", "The reference record is invalid. Register it again."],
    "norm-name-empty": ["基準の名前を入れてください。", "Enter a name for the reference."],
    "norm-full": ["基準の記録が上限に達しています。使わないものを削除してください。", "The reference records are full. Delete unused ones."],
    "settings-failed": ["設定を保存できませんでした。", "Could not save the settings."],
    busy: ["別の計算が実行中です。", "Another computation is running."],
    cancelled: ["取り消しました。", "Cancelled."],
    "store-conflict": ["記録が別の場所で更新されました。もう一度保存してください。", "The record changed elsewhere. Save again."],
  };
  const computeCodes: Record<string, [string, string]> = {
    "no-endpoint": ["環境設定 ＞ 外部の計算機 で計算機を登録してください。", "Register a compute endpoint in the settings."],
    "colab-not-configured": ["環境設定 ＞ 外部の計算機 で Colab の設定を確かめてください（計算機が使える状態になっていません）。", "Check the Colab setup in the compute settings; the endpoint is not ready."],
    "unknown-endpoint": ["指定された計算機が登録にありません。環境設定 ＞ 外部の計算機 を確かめてください。", "The endpoint is not registered. Check the compute settings."],
    "t4-not-available": ["Colab の GPU（T4）を確保できませんでした。時間をおくか、別の計算機を選んでください。", "A Colab T4 GPU is not available. Try later or choose another endpoint."],
    "colab-signin-required": ["環境設定 ＞ 外部の計算機 で Google にログインしてください。", "Sign in to Google in the compute settings."],
    "local-unavailable": ["この PC の計算機を使えません。環境設定 ＞ 外部の計算機 を確かめてください。", "The local compute endpoint is unavailable."],
    "npz-duplicate-positions": ["同じ位置のスライスが 2 枚以上あります。1 回ぶんの撮影だけのシリーズで試してください。", "Duplicate slice positions."],
    "npz-uneven-spacing": ["スライスの間隔が揃っていません。", "Uneven slice spacing."],
  };
  if (code === "compute-refused" && computeCodes[detail]) return t(...computeCodes[detail]!);
  // AI オーケストレータ経由の失敗: 計算機の理由（未登録・ログイン要など）はその案内を、それ以外は原因の符号を添える
  if (code === "orch-failed") {
    if (computeCodes[detail]) return t(...computeCodes[detail]!);
    const base = t(...known["orch-failed"]!);
    return detail ? `${base}（${detail}）` : base;
  }
  if (known[code]) return t(...known[code]!);
  return detail && detail !== code ? `${code}: ${detail}` : code;
}

export function flagText(t: Tr, flag: string): string {
  if (flag.startsWith("lobes-missing:")) {
    const names = flag.slice("lobes-missing:".length);
    return t(`次の肺葉が AI の結果にありません（無い葉は空として扱い、揃った葉だけで解析しています）: ${names}`, `These lobes were not in the AI result (treated as empty; only the present lobes were analyzed): ${names}`);
  }
  const m: Record<string, [string, string]> = {
    "touches-first-or-last-slice": ["肺が撮影範囲の端まで続いています（容積と指標は撮影範囲内の値）。", "The lungs reach the first or last slice."],
    "touches-fov-edge": ["肺が画像の左右・前後の端に接しています。", "The lungs touch the edge of the field of view."],
    "no-trachea": ["気管が見つかりません。気道が肺に含まれている可能性があります。", "Trachea not found; airways may be included."],
    "no-carina": ["気管の分岐部が見つかりません。", "Carina not found."],
    "carina-retried": ["気管の分岐部を肺の上端より上で検出したため、気管を追い直しました。気管と肺の上部を確かめてください。", "The carina was first detected above the lung apex, so the trachea was re-tracked. Check the trachea and the upper lungs."],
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
    bands: t("帯の強さを測定", "measuring band strengths"),
    normalize: t("帯の強さを基準に合わせる反復", "iterating to match the reference"),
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
