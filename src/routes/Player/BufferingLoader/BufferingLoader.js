// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const PropTypes = require('prop-types');
const classnames = require('classnames');
const { default: Image } = require('stremio/components/Image');
const styles = require('./styles');

/**
 * While a video opens: the title's logo, filling up as a torrent gets ready.
 * Its name if it has no logo, and Neo's logo if there is no title at all. Once
 * the video has started, a small spinner that leaves the picture visible, and
 * below it why it stands still, where that is known.
 */
const BufferingLoader = React.forwardRef(({ className, started, metaItem, progress, note }, ref) => {
    const loading = !!metaItem && metaItem.type === 'Loading';
    const title = metaItem?.type === 'Ready' ? metaItem.content : null;
    const mark = (part) => (
        <Image
            className={classnames(styles['logo'], styles[part])}
            src={title?.logo}
            alt={' '}
            renderFallback={() => title?.name ?
                <div className={classnames(styles['name'], styles[part])}>{title.name}</div>
                :
                <img className={classnames(styles['logo'], styles['neo'], styles[part])} src={require('/assets/images/stremio_custom_logo.svg')} alt={' '} />
            }
        />
    );
    return (
        <div ref={ref} className={classnames(className, styles['buffering-loader-container'])}>
            {
                started ?
                    <React.Fragment>
                        <div className={styles['spinner']} />
                        {note ? <div className={styles['note']} role={'status'}>{note}</div> : null}
                    </React.Fragment>
                    :
                    // Nothing yet, rather than Neo's logo for a moment
                    loading ?
                        null
                        :
                        <div className={styles['mark']}>
                            {mark('empty')}
                            <div className={styles['full']} style={{ clipPath: `inset(0 ${100 - progress}% 0 0)` }}>
                                {mark('filled')}
                            </div>
                        </div>
            }
        </div>
    );
});

BufferingLoader.displayName = 'BufferingLoader';

BufferingLoader.propTypes = {
    className: PropTypes.string,
    started: PropTypes.bool,
    metaItem: PropTypes.object,
    progress: PropTypes.number,
    note: PropTypes.string,
};

module.exports = BufferingLoader;
