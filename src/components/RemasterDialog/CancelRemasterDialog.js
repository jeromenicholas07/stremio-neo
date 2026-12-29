// Asked before a remaster is cancelled that has hours of work in it.

const React = require('react');
const PropTypes = require('prop-types');
const ModalDialog = require('stremio/components/ModalDialog');
const styles = require('./styles');

const CancelRemasterDialog = ({ percent, onCancel, onClose }) => (
    <ModalDialog
        className={styles['remaster-dialog']}
        title={'Cancel the remaster?'}
        buttons={[
            { label: 'Keep it', className: styles['cancel'], props: { onClick: onClose } },
            { label: 'Cancel it', props: { onClick: onCancel } },
        ]}
        onCloseRequest={onClose}
    >
        <div className={styles['question']}>
            {`The ${percent}% done so far would be lost. The film itself stays. If you only need the PC for a while, pause it instead: it goes on from there.`}
        </div>
    </ModalDialog>
);

CancelRemasterDialog.propTypes = {
    percent: PropTypes.number.isRequired,
    onCancel: PropTypes.func.isRequired,
    onClose: PropTypes.func.isRequired,
};

module.exports = CancelRemasterDialog;
