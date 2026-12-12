package ballance

import (
	"encoding/binary"
	"fmt"
	"math"
	"math/bits"
	"os"
	"rockoon/internal/fsutil"
)

type vtValueType int32

const (
	vtTypeNone   vtValueType = 0
	vtTypeInt    vtValueType = 1
	vtTypeFloat  vtValueType = 2
	vtTypeString vtValueType = 3
)

type vtValue struct {
	data []byte
}

func newVtFloat(f float32) vtValue {
	var b [4]byte
	binary.LittleEndian.PutUint32(b[:], math.Float32bits(f))
	return vtValue{data: b[:]}
}

func newVtInt(i int32) vtValue {
	var b [4]byte
	binary.LittleEndian.PutUint32(b[:], uint32(i))
	return vtValue{data: b[:]}
}

func newVtBool(v bool) vtValue {
	if v {
		return newVtInt(1)
	}
	return newVtInt(0)
}

func newVtString(s string) vtValue {
	return vtValue{data: []byte(s)}
}

func (v vtValue) toInt() int32 {
	if len(v.data) < 4 {
		return 0
	}
	return int32(binary.LittleEndian.Uint32(v.data[:4]))
}

func (v vtValue) toFloat() float32 {
	if len(v.data) < 4 {
		return 0
	}
	return math.Float32frombits(binary.LittleEndian.Uint32(v.data[:4]))
}

func (v vtValue) toBool() bool {
	return v.toInt() != 0
}

func (v vtValue) toString() string {
	return string(v.data)
}

type vtColumn struct {
	name      string
	valueType vtValueType
	values    []vtValue
}

type vtTable struct {
	name string
	cols []vtColumn
}

type tdb struct {
	dbPath string
	tables []*vtTable
}

func decodeByte(b byte) byte {
	b = bits.RotateLeft8(b, 3)
	b = b ^ 0xAF ^ 0xFF
	if b == 0xFF {
		return 0
	}
	return b + 1
}

func encodeByte(b byte) byte {
	if b == 0 {
		b = 0xFF
	} else {
		b = b - 1
	}
	b = b ^ 0xFF ^ 0xAF
	return bits.RotateLeft8(b, -3)
}

func findEOS(data []byte, start int) (int, error) {
	for i := start; i < len(data); i++ {
		if data[i] == 0x00 {
			return i, nil
		}
	}
	return 0, fmt.Errorf("TDB parse error: cannot find string's end")
}

func newTdb(path string) *tdb {
	return &tdb{dbPath: path}
}

func (db *tdb) load() error {
	content, err := os.ReadFile(db.dbPath)
	if err != nil {
		return err
	}
	for i := range content {
		content[i] = decodeByte(content[i])
	}
	db.tables = nil

	i := 0
	for i < len(content) {
		eos, err := findEOS(content, i)
		if err != nil {
			return err
		}
		tableName := string(content[i:eos])
		i = eos + 1

		if i+16 > len(content) {
			return fmt.Errorf("TDB parse error: truncated table header for %s", tableName)
		}
		// skip chunk_size (4 bytes)
		i += 4
		colCount := int(int32(binary.LittleEndian.Uint32(content[i : i+4])))
		i += 4
		rowCount := int(int32(binary.LittleEndian.Uint32(content[i : i+4])))
		i += 4
		// skip 4x 0xFF separator
		i += 4

		table := &vtTable{
			name: tableName,
			cols: make([]vtColumn, 0, colCount),
		}
		for c := 0; c < colCount; c++ {
			eos, err := findEOS(content, i)
			if err != nil {
				return err
			}
			fieldName := string(content[i:eos])
			i = eos + 1
			if i+4 > len(content) {
				return fmt.Errorf("TDB parse error: truncated field type")
			}
			fieldType := vtValueType(int32(binary.LittleEndian.Uint32(content[i : i+4])))
			i += 4
			table.cols = append(table.cols, vtColumn{
				name:      fieldName,
				valueType: fieldType,
				values:    make([]vtValue, 0, rowCount),
			})
		}

		for c := 0; c < colCount; c++ {
			col := &table.cols[c]
			for r := 0; r < rowCount; r++ {
				var val []byte
				if col.valueType == vtTypeString {
					eos, err := findEOS(content, i)
					if err != nil {
						return err
					}
					val = append([]byte(nil), content[i:eos]...)
					i = eos + 1
				} else {
					if i+4 > len(content) {
						return fmt.Errorf("TDB parse error: truncated value")
					}
					val = append([]byte(nil), content[i:i+4]...)
					i += 4
				}
				col.values = append(col.values, vtValue{data: val})
			}
		}

		db.tables = append(db.tables, table)
	}
	return nil
}

func (db *tdb) dump() error {
	if db.dbPath == "" {
		return fmt.Errorf("TDB parse error: no path specified")
	}

	var content []byte
	placeholder := []byte{0xFF, 0xFF, 0xFF, 0xFF}

	for _, table := range db.tables {
		content = append(content, table.name...)
		content = append(content, 0x00)

		chunkSizeOffset := len(content)
		content = append(content, placeholder...)
		chunkSizeStart := chunkSizeOffset + 4

		var buf [4]byte
		binary.LittleEndian.PutUint32(buf[:], uint32(int32(len(table.cols))))
		content = append(content, buf[:]...)

		rowCount := 0
		if len(table.cols) > 0 {
			rowCount = len(table.cols[0].values)
		}
		binary.LittleEndian.PutUint32(buf[:], uint32(int32(rowCount)))
		content = append(content, buf[:]...)
		content = append(content, placeholder...)

		for _, col := range table.cols {
			content = append(content, col.name...)
			content = append(content, 0x00)
			binary.LittleEndian.PutUint32(buf[:], uint32(int32(col.valueType)))
			content = append(content, buf[:]...)
		}

		for _, col := range table.cols {
			for _, v := range col.values {
				if col.valueType == vtTypeString {
					content = append(content, v.data...)
					content = append(content, 0x00)
				} else {
					if len(v.data) >= 4 {
						content = append(content, v.data[:4]...)
					} else {
						content = append(content, 0, 0, 0, 0)
					}
				}
			}
		}

		chunkSize := int32(len(content) - chunkSizeStart)
		binary.LittleEndian.PutUint32(content[chunkSizeOffset:chunkSizeOffset+4], uint32(chunkSize))
	}

	for i := range content {
		content[i] = encodeByte(content[i])
	}

	return fsutil.WriteFileAtomic(db.dbPath, content, 0o644)
}

func (db *tdb) getTable(name string) (*vtTable, error) {
	for _, t := range db.tables {
		if t.name == name {
			return t, nil
		}
	}
	return nil, fmt.Errorf("TDB parse error: cannot find table %s", name)
}

func (db *tdb) getTableMut(name string) *vtTable {
	for _, t := range db.tables {
		if t.name == name {
			return t
		}
	}
	t := &vtTable{name: name}
	db.tables = append(db.tables, t)
	return t
}
