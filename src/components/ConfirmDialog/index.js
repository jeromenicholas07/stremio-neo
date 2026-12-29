// A question before something is lost: the way out first, then what is done.

const React = require('react');
const PropTypes = require('prop-types');
const ModalDialog = require('stremio/components/ModalDialog');
const styles = require('./styles');

const ConfirmDialog = ({ title, keep = 'Keep', confirm, onConfirm, onClose, children }) => (
    <ModalDialog
        className={styles['confirm-dialog']}
        title={title}
        buttons={[
            { label: keep, className: styles['keep'], props: { onClick: onClose } },
            { label: confirm, className: styles['confirm'], props: { onClick: onConfirm } },
        ]}
        onCloseRequest={onClose}
    >
        <div className={styles['question']}>{children}</div>
    </ModalDialog>
);

ConfirmDialog.propTypes = {
    title: PropTypes.string.isRequired,
    keep: PropTypes.string,
    confirm: PropTypes.string.isRequired,
    onConfirm: PropTypes.func.isRequired,
    onClose: PropTypes.func.isRequired,
    children: PropTypes.node,
};

module.exports = ConfirmDialog;
