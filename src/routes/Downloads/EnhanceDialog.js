// AI Enhance for a film that is downloaded: the same choices as in the card on
// its title's page.

const React = require('react');
const PropTypes = require('prop-types');
const EnhanceForm = require('stremio/components/EnhanceForm');
const ModalDialog = require('stremio/components/ModalDialog');
const { episodeLabel } = require('stremio/services/downloads');
const { useRemasterActions, levelsOf } = require('stremio/services/remaster');
const { taskOfFile } = require('stremio/services/remaster/copies');
const styles = require('./styles');

const EnhanceDialog = ({ item, engine, onClose }) => {
    const { start } = useRemasterActions();
    const file = item.sourceName || item.stream.filename || item.fileName;
    const [task, setTask] = React.useState(() => taskOfFile(file, levelsOf(item), item.name));
    const onStart = async (level, sound) => {
        if (!await start(item.id, level, sound)) return false;
        onClose();
        return true;
    };
    return (
        <ModalDialog className={styles['enhance-dialog']} title={`Enhance ${[item.name, episodeLabel(item)].filter(Boolean).join(' ')}`} onCloseRequest={onClose}>
            <div className={styles['enhance-dialog-content']}>
                <EnhanceForm
                    type={item.type}
                    seconds={null}
                    engine={engine}
                    levels={levelsOf(item)}
                    task={task}
                    onTask={setTask}
                    copy={{ file, size: item.size, from: null, here: true }}
                    copies={null}
                    onStart={onStart}
                />
            </div>
        </ModalDialog>
    );
};

EnhanceDialog.propTypes = { item: PropTypes.object.isRequired, engine: PropTypes.object.isRequired, onClose: PropTypes.func.isRequired };

module.exports = EnhanceDialog;
