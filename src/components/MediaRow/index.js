// One line in a list of films: what it is, how far it is, and what can be done
// with it. The same in a title's list of streams and on the Downloads page.

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const ActionButton = require('stremio/components/ActionButton');
const { default: Button } = require('stremio/components/Button');
const ProgressBar = require('stremio/components/ProgressBar');
const styles = require('./styles');

const MediaRow = ({ className, label, sublabel, title, tags, status, tone, aside, percent, accent, playTitle, playWait, href, onPlay, children }) => {
    const playable = Boolean(href || onPlay);
    const content = (
        <React.Fragment>
            <div className={styles['label']}>
                <div className={styles['name']}>{label}</div>
                {sublabel ? <div className={styles['sublabel']}>{sublabel}</div> : null}
            </div>
            <div className={styles['details']}>
                {
                    title || (tags && tags.length > 0) ?
                        <div className={styles['title-line']}>
                            <span className={styles['title']} title={title}>{title}</span>
                            {(tags || []).map((tag) => <span key={tag} className={styles['tag']}>{tag}</span>)}
                        </div>
                        :
                        null
                }
                <div className={styles['status-line']}>
                    <span className={styles['status']} data-tone={tone}>{status}</span>
                    {aside ? <span className={styles['aside']}>{aside}</span> : null}
                </div>
                {typeof percent === 'number' ? <ProgressBar className={styles['bar']} percent={percent} accent={accent} /> : null}
            </div>
        </React.Fragment>
    );
    return (
        <div className={classnames(className, styles['media-row'], { [styles['accent']]: accent })}>
            {
                playable ?
                    <Button className={classnames(styles['main'], styles['playable'])} title={playTitle} href={href} onClick={onPlay}>{content}</Button>
                    :
                    <div className={styles['main']}>{content}</div>
            }
            <div className={styles['actions']}>
                {/* The line itself is there for the keyboard. */}
                {playable ? <ActionButton className={styles['play']} title={playTitle || 'Play'} icon={'play'} tabIndex={-1} href={href} onClick={onPlay} /> : null}
                {!playable && playWait ? <span title={playWait}><ActionButton className={classnames(styles['play'], styles['not-yet'])} title={playWait} icon={'play'} tabIndex={-1} disabled={true} /></span> : null}
                {children}
            </div>
        </div>
    );
};

MediaRow.propTypes = {
    className: PropTypes.string,
    // The column on the left: whose it is, or which episode.
    label: PropTypes.string.isRequired,
    sublabel: PropTypes.string,
    title: PropTypes.string,
    tags: PropTypes.arrayOf(PropTypes.string),
    status: PropTypes.string,
    tone: PropTypes.oneOf(['ready', 'problem']),
    // Beside the status: a size, or the time left.
    aside: PropTypes.string,
    // A bar, while it isn't finished.
    percent: PropTypes.number,
    // In AI Enhance's color.
    accent: PropTypes.bool,
    // With either of these the line plays it, and has a button that says so.
    playTitle: PropTypes.string,
    href: PropTypes.string,
    onPlay: PropTypes.func,
    // Not playable yet, but soon: the button is there and says when.
    playWait: PropTypes.string,
    // More buttons at the end of the line.
    children: PropTypes.node,
};

module.exports = MediaRow;
