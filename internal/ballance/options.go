package ballance

import (
	"fmt"
	"math"
)

type BallanceHighscore struct {
	Player string `json:"player"`
	Score  int32  `json:"score"`
}

type BallanceOptions struct {
	Volume            float32               `json:"volume"`
	SyncToScreen      bool                  `json:"syncToScreen"`
	KeyForward        int32                 `json:"keyForward"`
	KeyBackward       int32                 `json:"keyBackward"`
	KeyLeft           int32                 `json:"keyLeft"`
	KeyRight          int32                 `json:"keyRight"`
	KeyRotateCam      int32                 `json:"keyRotateCam"`
	KeyLiftCam        int32                 `json:"keyLiftCam"`
	InvertCamRotation bool                  `json:"invertCamRotation"`
	CloudLayer        bool                  `json:"cloudLayer"`
	LastPlayer        string                `json:"lastPlayer"`
	LevelLock         []bool                `json:"levelLock"`
	Highscores        [][]BallanceHighscore `json:"highscores"`
}

func NewBallanceOptions() BallanceOptions {
	hs := make([][]BallanceHighscore, 13)
	for i := range hs {
		hs[i] = make([]BallanceHighscore, 10)
	}
	return BallanceOptions{
		LevelLock:  make([]bool, 12),
		Highscores: hs,
	}
}

func ReadOptions(path string) (BallanceOptions, error) {
	opts := NewBallanceOptions()
	db := newTdb(path)
	if err := db.load(); err != nil {
		return opts, err
	}

	table, err := db.getTable("DB_Options")
	if err != nil {
		return opts, err
	}
	if len(table.cols) < 11 {
		return opts, fmt.Errorf("DB_Options has fewer than 11 columns")
	}
	opts.Volume = table.cols[0].values[0].toFloat()
	opts.SyncToScreen = table.cols[1].values[0].toBool()
	opts.KeyForward = table.cols[2].values[0].toInt()
	opts.KeyBackward = table.cols[3].values[0].toInt()
	opts.KeyLeft = table.cols[4].values[0].toInt()
	opts.KeyRight = table.cols[5].values[0].toInt()
	opts.KeyRotateCam = table.cols[6].values[0].toInt()
	opts.KeyLiftCam = table.cols[7].values[0].toInt()
	opts.InvertCamRotation = table.cols[8].values[0].toBool()
	opts.LastPlayer = table.cols[9].values[0].toString()
	opts.CloudLayer = table.cols[10].values[0].toBool()

	lockTable, err := db.getTable("DB_Levelfreischaltung")
	if err != nil {
		return opts, err
	}
	for i := 0; i < 12 && i < len(lockTable.cols[0].values); i++ {
		opts.LevelLock[i] = lockTable.cols[0].values[i].toBool()
	}

	for i := 0; i < 13; i++ {
		tableName := fmt.Sprintf("DB_Highscore_Lv%02d", i+1)
		if hsTable, err := db.getTable(tableName); err == nil && len(hsTable.cols) >= 2 {
			for j := 0; j < 10 && j < len(hsTable.cols[0].values) && j < len(hsTable.cols[1].values); j++ {
				opts.Highscores[i][j].Player = hsTable.cols[0].values[j].toString()
				opts.Highscores[i][j].Score = hsTable.cols[1].values[j].toInt()
			}
		}
	}

	return opts, nil
}

// SaveOptions updates the option, unlock and highscore tables of Database.tdb.
// The existing file is loaded first so tables Rockoon does not know about (and
// the table order the game wrote) are kept; only an unreadable file is rebuilt.
func SaveOptions(path string, opts BallanceOptions) error {
	db := newTdb(path)
	if err := db.load(); err != nil {
		db.tables = nil
	}

	vol := float32(math.Round(float64(opts.Volume)*100.0) / 100.0)

	t := db.getTableMut("DB_Options")
	t.cols = []vtColumn{
		{name: "Volume", valueType: vtTypeFloat, values: []vtValue{newVtFloat(vol)}},
		{name: "Synch to Screen?", valueType: vtTypeInt, values: []vtValue{newVtBool(opts.SyncToScreen)}},
		{name: "Key Forward", valueType: vtTypeInt, values: []vtValue{newVtInt(opts.KeyForward)}},
		{name: "Key Backward", valueType: vtTypeInt, values: []vtValue{newVtInt(opts.KeyBackward)}},
		{name: "Key Left", valueType: vtTypeInt, values: []vtValue{newVtInt(opts.KeyLeft)}},
		{name: "Key Right", valueType: vtTypeInt, values: []vtValue{newVtInt(opts.KeyRight)}},
		{name: "Key Rotate Cam", valueType: vtTypeInt, values: []vtValue{newVtInt(opts.KeyRotateCam)}},
		{name: "Key Lift Cam", valueType: vtTypeInt, values: []vtValue{newVtInt(opts.KeyLiftCam)}},
		{name: "Invert Cam Rotation?", valueType: vtTypeInt, values: []vtValue{newVtBool(opts.InvertCamRotation)}},
		{name: "LastPlayer", valueType: vtTypeString, values: []vtValue{newVtString(opts.LastPlayer)}},
		{name: "CloudLayer?", valueType: vtTypeInt, values: []vtValue{newVtBool(opts.CloudLayer)}},
	}

	lockVals := make([]vtValue, 12)
	for i := 0; i < 12; i++ {
		v := false
		if i < len(opts.LevelLock) {
			v = opts.LevelLock[i]
		}
		lockVals[i] = newVtBool(v)
	}
	db.getTableMut("DB_Levelfreischaltung").cols = []vtColumn{
		{name: "Freigeschaltet?", valueType: vtTypeInt, values: lockVals},
	}

	for i := 0; i < 13; i++ {
		tableName := fmt.Sprintf("DB_Highscore_Lv%02d", i+1)
		players := make([]vtValue, 10)
		points := make([]vtValue, 10)
		for j := 0; j < 10; j++ {
			var p string
			var s int32
			if i < len(opts.Highscores) && j < len(opts.Highscores[i]) {
				p = opts.Highscores[i][j].Player
				s = opts.Highscores[i][j].Score
			}
			players[j] = newVtString(p)
			points[j] = newVtInt(s)
		}
		db.getTableMut(tableName).cols = []vtColumn{
			{name: "Playername", valueType: vtTypeString, values: players},
			{name: "Points", valueType: vtTypeInt, values: points},
		}
	}

	return db.dump()
}
